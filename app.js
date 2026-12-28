// Bajet Tracker — offline-first expense tracker synced with Supabase.
(function () {
  "use strict";
  const C = window.BajetCycle;
  const TABLES = ["expenses", "categories", "holidays"];
  const DEFAULT_CATEGORIES = ["Food", "Transport", "Fuel", "Bills", "Shopping", "Health", "Family", "Entertainment", "Others"];
  const $ = (id) => document.getElementById(id);

  let client = null;
  let user = null;
  let state = null;
  let syncing = false;
  let syncError = null;
  let syncTimer = null;
  let view = "home";
  let homeCycle = null;
  let listMode = "cycle";
  let listPeriod = null;
  let editingId = null;

  // ---------- helpers ----------
  const money = (n) => "RM " + Number(n || 0).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nowIso = () => new Date().toISOString();
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  const fmtDay = (s) => C.fromStr(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const fmtShort = (s) => C.fromStr(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

  async function stableId(key) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const h = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), 2500);
  }

  // ---------- local store ----------
  const storeKey = () => "bajet:" + user.id;
  function emptyState() {
    return { expenses: {}, categories: {}, holidays: {}, outbox: {}, lastPull: {}, seeded: {} };
  }
  function load() {
    try { state = Object.assign(emptyState(), JSON.parse(localStorage.getItem(storeKey())) || {}); }
    catch { state = emptyState(); }
  }
  function save() { localStorage.setItem(storeKey(), JSON.stringify(state)); }

  function putLocal(table, row) {
    row.updated_at = nowIso();
    state[table][row.id] = row;
    state.outbox[table + ":" + row.id] = { table, row };
    save();
    renderAll();
    scheduleSync(600);
  }

  const active = (table) => Object.values(state[table]).filter((r) => !r.deleted);
  const pendingCount = () => Object.keys(state.outbox).length;

  function categoryNames() {
    const names = active("categories").map((c) => c.name);
    if (!names.length && !state.seeded.categories) return DEFAULT_CATEGORIES.slice();
    return names.sort((a, b) => (a === "Others") - (b === "Others") || a.localeCompare(b));
  }
  function holidaySet() {
    const rows = active("holidays");
    if (!rows.length && !state.seeded.holidays) return new Set(window.BAJET_DEFAULT_HOLIDAYS.map((h) => h[0]));
    return new Set(rows.map((h) => h.day));
  }

  // ---------- sync ----------
  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, ms);
  }

  async function sync() {
    if (!user || syncing) return;
    if (!navigator.onLine) { renderBadge(); return; }
    syncing = true;
    syncError = null;
    renderBadge();
    try {
      // 1. push local changes
      for (const table of TABLES) {
        const items = Object.entries(state.outbox).filter(([, v]) => v.table === table);
        if (!items.length) continue;
        const rows = items.map(([, v]) => {
          const r = Object.assign({}, v.row, { user_id: user.id });
          delete r.updated_at; delete r.created_at;
          return r;
        });
        const { error } = await client.from(table).upsert(rows);
        if (error) throw error;
        for (const [k, v] of items) if (state.outbox[k] === v) delete state.outbox[k];
        save();
      }
      // 2. pull server changes
      for (const table of TABLES) {
        let since = state.lastPull[table] || "1970-01-01T00:00:00Z";
        for (;;) {
          const { data, error } = await client.from(table).select("*")
            .gt("updated_at", since).order("updated_at", { ascending: true }).limit(1000);
          if (error) throw error;
          for (const row of data) {
            if (table === "expenses") row.amount = Number(row.amount);
            if (!state.outbox[table + ":" + row.id]) state[table][row.id] = row;
            since = row.updated_at;
          }
          state.lastPull[table] = since;
          if (data.length < 1000) break;
        }
      }
      save();
      await seedIfEmpty();
    } catch (e) {
      console.error(e);
      syncError = e.message || String(e);
    } finally {
      syncing = false;
      renderAll();
      if (pendingCount() && !syncError) scheduleSync(500);
    }
  }

  // Copy default categories and holidays once, after a pull shows the account has none.
  async function seedIfEmpty() {
    let changed = false;
    if (!state.seeded.categories) {
      if (!Object.keys(state.categories).length) {
        for (const name of DEFAULT_CATEGORIES) {
          const id = await stableId(user.id + ":cat:" + name.toLowerCase());
          putRaw("categories", { id, name, deleted: false });
        }
      }
      state.seeded.categories = true;
      changed = true;
    }
    if (!state.seeded.holidays) {
      if (!Object.keys(state.holidays).length) {
        for (const [day, name] of window.BAJET_DEFAULT_HOLIDAYS) {
          const id = await stableId(user.id + ":hol:" + day);
          putRaw("holidays", { id, day, name, deleted: false });
        }
      }
      state.seeded.holidays = true;
      changed = true;
    }
    if (changed) { save(); if (pendingCount()) scheduleSync(100); }
  }
  function putRaw(table, row) {
    row.updated_at = nowIso();
    state[table][row.id] = row;
    state.outbox[table + ":" + row.id] = { table, row };
  }

  function renderBadge() {
    const b = $("syncBadge");
    const n = pendingCount();
    let text, cls;
    if (!navigator.onLine) { text = n ? `Offline · ${n} pending` : "Offline"; cls = "warn"; }
    else if (syncing) { text = "Syncing…"; cls = ""; }
    else if (syncError) { text = "Sync error"; cls = "err"; }
    else if (n) { text = `${n} pending`; cls = "warn"; }
    else { text = "Synced"; cls = "ok"; }
    b.textContent = text;
    b.className = "badge " + cls;
    b.hidden = !user;
    const info = $("syncInfo");
    if (info) info.textContent = syncError ? "Last sync error: " + syncError : (n ? `${n} change(s) wait to sync.` : "All changes are saved to the cloud.");
  }

  // ---------- views ----------
  function show(name) {
    view = name;
    for (const s of document.querySelectorAll(".view")) s.hidden = s.id !== "view-" + name;
    const loggedIn = ["home", "list", "settings"].includes(name);
    $("tabbar").hidden = !loggedIn;
    $("fab").hidden = !loggedIn || name === "settings";
    for (const b of document.querySelectorAll(".tabbar button")) b.classList.toggle("active", b.dataset.view === name);
    renderAll();
  }

  function inRange(rows, p) { return rows.filter((e) => e.spent_on >= p.start && e.spent_on <= p.end); }
  function sortEntries(rows) {
    return rows.sort((a, b) => b.spent_on.localeCompare(a.spent_on) || String(b.created_at || b.updated_at).localeCompare(String(a.created_at || a.updated_at)));
  }

  function entryHtml(e, withDate) {
    const meta = [withDate ? fmtShort(e.spent_on) : null, e.payment_method, e.note].filter(Boolean).map(esc).join(" · ");
    return `<li data-id="${esc(e.id)}"><div><strong>${esc(e.category)}</strong><small>${meta}</small></div><span class="amt">${money(e.amount)}</span></li>`;
  }

  function renderHome() {
    const hs = holidaySet();
    if (!homeCycle) homeCycle = C.cycleFor(C.today(), hs);
    else homeCycle = C.cycleOf(homeCycle.year, homeCycle.month0, hs);
    const c = homeCycle;
    const today = C.today();
    $("homeCycleName").textContent = c.name;
    $("homeCycleRange").textContent = `${fmtDay(c.start)} – ${fmtDay(c.end)}`;

    const rows = inRange(active("expenses"), c);
    const total = rows.reduce((s, e) => s + Number(e.amount), 0);
    $("statTotal").textContent = money(total);

    const length = C.daysBetween(c.start, c.end) + 1;
    let elapsed;
    if (today < c.start) {
      $("statDaysLabel").textContent = "Starts in";
      $("statDays").textContent = C.daysBetween(today, c.start) + " days";
      elapsed = 0;
    } else if (today > c.end) {
      $("statDaysLabel").textContent = "Cycle length";
      $("statDays").textContent = length + " days";
      elapsed = length;
    } else {
      const left = C.daysBetween(today, c.nextPay);
      $("statDaysLabel").textContent = "Days to salary";
      $("statDays").textContent = left + (left === 1 ? " day" : " days");
      $("statDays").title = "Next salary: " + fmtDay(c.nextPay);
      elapsed = C.daysBetween(c.start, today) + 1;
    }
    $("statAvg").textContent = elapsed ? money(total / elapsed) : "—";

    const byCat = {};
    for (const e of rows) byCat[e.category] = (byCat[e.category] || 0) + Number(e.amount);
    const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    const max = cats.length ? cats[0][1] : 1;
    $("catChart").innerHTML = cats.length
      ? cats.map(([name, v]) => `<div class="bar-row"><span class="bar-name">${esc(name)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, (v / max) * 100)}%"></div></div><span class="bar-val">${money(v)}<small>${Math.round((v / total) * 100)}%</small></span></div>`).join("")
      : `<p class="muted">No expenses in this cycle.</p>`;

    const recent = sortEntries(active("expenses")).slice(0, 10);
    $("recentList").innerHTML = recent.length ? recent.map((e) => entryHtml(e, true)).join("") : `<li class="muted">No entries yet. Tap + to add one.</li>`;
  }

  function renderList() {
    const hs = holidaySet();
    for (const b of document.querySelectorAll(".segmented button")) b.classList.toggle("active", b.dataset.mode === listMode);
    if (!listPeriod || listPeriod.mode !== listMode) {
      const t = C.today();
      listPeriod = listMode === "cycle" ? C.cycleFor(t, hs) : C.monthOf(C.fromStr(t).getFullYear(), C.fromStr(t).getMonth());
      listPeriod.mode = listMode;
    } else if (listMode === "cycle") {
      listPeriod = Object.assign(C.cycleOf(listPeriod.year, listPeriod.month0, hs), { mode: "cycle" });
    }
    const p = listPeriod;
    $("listPeriodName").textContent = p.name;
    $("listPeriodRange").textContent = `${fmtDay(p.start)} – ${fmtDay(p.end)}`;
    const rows = sortEntries(inRange(active("expenses"), p));
    $("listTotal").textContent = money(rows.reduce((s, e) => s + Number(e.amount), 0));
    const groups = {};
    for (const e of rows) (groups[e.spent_on] = groups[e.spent_on] || []).push(e);
    $("listGroups").innerHTML = rows.length
      ? Object.entries(groups).map(([day, list]) => {
          const sum = list.reduce((s, e) => s + Number(e.amount), 0);
          return `<div class="card"><div class="group-head"><span>${fmtDay(day)}</span><span>${money(sum)}</span></div><ul class="entries">${list.map((e) => entryHtml(e, false)).join("")}</ul></div>`;
        }).join("")
      : `<div class="card muted">No expenses in this period.</div>`;
  }

  function renderSettings() {
    $("accountEmail").textContent = user ? "Signed in as " + user.email : "";
    $("catList").innerHTML = categoryNames().map((n) => `<li>${esc(n)}<button type="button" data-delcat="${esc(n)}" aria-label="Delete ${esc(n)}">×</button></li>`).join("");

    const hs = holidaySet();
    const sel = $("holYear");
    const years = new Set([new Date().getFullYear(), new Date().getFullYear() + 1]);
    for (const d of hs) years.add(Number(d.slice(0, 4)));
    const current = Number(sel.value) || new Date().getFullYear();
    sel.innerHTML = [...years].sort().map((y) => `<option ${y === current ? "selected" : ""}>${y}</option>`).join("");
    const year = Number(sel.value);

    const hol = active("holidays").filter((h) => h.day.startsWith(year + "-")).sort((a, b) => a.day.localeCompare(b.day));
    $("holList").innerHTML = hol.length
      ? hol.map((h) => `<li><div><strong>${fmtDay(h.day)}</strong><small>${esc(h.name)}</small></div><button type="button" class="icon small" data-delhol="${esc(h.id)}" aria-label="Delete">×</button></li>`).join("")
      : `<li class="muted">${state.seeded.holidays ? "No holidays for this year. Add them below." : "Holidays load after the first sync."}</li>`;

    const pays = [];
    for (let m = 0; m < 12; m++) {
      const p = C.payday(year, m, hs);
      const moved = !p.endsWith("-28");
      pays.push(`<li><div><strong>${C.fromStr(p).toLocaleDateString("en-GB", { month: "long" })}</strong></div><span class="${moved ? "moved" : ""}">${fmtDay(p)}${moved ? " ⟵" : ""}</span></li>`);
    }
    $("paydayList").innerHTML = pays.join("");
  }

  function renderAll() {
    if (!user || !state) return;
    renderBadge();
    if (view === "home") renderHome();
    else if (view === "list") renderList();
    else if (view === "settings") renderSettings();
  }

  // ---------- expense dialog ----------
  function openDialog(id) {
    editingId = id || null;
    const e = id ? state.expenses[id] : null;
    $("dlgTitle").textContent = e ? "Edit expense" : "Add expense";
    $("dlgDelete").hidden = !e;
    const names = categoryNames();
    if (e && !names.includes(e.category)) names.push(e.category);
    $("fCategory").innerHTML = names.map((n) => `<option>${esc(n)}</option>`).join("");
    $("fAmount").value = e ? Number(e.amount).toFixed(2) : "";
    $("fDate").value = e ? e.spent_on : C.today();
    const firstCat = names.includes("Food") ? "Food" : names[0];
    $("fCategory").value = e ? e.category : (localStorage.getItem("bajet:lastCat") || firstCat);
    if (!$("fCategory").value) $("fCategory").value = firstCat;
    $("fPayment").value = e ? (e.payment_method || "") : (localStorage.getItem("bajet:lastPay") || "");
    $("fNote").value = e ? (e.note || "") : "";
    $("expenseDialog").showModal();
    if (!e) setTimeout(() => $("fAmount").focus(), 50);
  }

  function saveDialog(ev) {
    ev.preventDefault();
    const raw = $("fAmount").value.trim().replace(",", ".");
    const amount = Math.round(Number(raw) * 100) / 100;
    if (!/^\d+(\.\d{1,2})?$/.test(raw) || !(amount > 0)) {
      $("fAmount").setCustomValidity("Enter an amount like 12.50");
      $("fAmount").reportValidity();
      return;
    }
    const base = editingId ? state.expenses[editingId] : { id: uuid(), created_at: nowIso() };
    const row = Object.assign({}, base, {
      amount,
      spent_on: $("fDate").value,
      category: $("fCategory").value,
      payment_method: $("fPayment").value || null,
      note: $("fNote").value.trim() || null,
      deleted: false,
    });
    localStorage.setItem("bajet:lastCat", row.category);
    localStorage.setItem("bajet:lastPay", row.payment_method || "");
    putLocal("expenses", row);
    $("expenseDialog").close();
    toast(editingId ? "Expense updated" : "Expense added");
  }

  function deleteExpense() {
    if (!editingId || !confirm("Delete this expense?")) return;
    putLocal("expenses", Object.assign({}, state.expenses[editingId], { deleted: true }));
    $("expenseDialog").close();
    toast("Expense deleted");
  }

  // ---------- CSV ----------
  function exportCsv() {
    const hs = holidaySet();
    const rows = active("expenses").sort((a, b) => a.spent_on.localeCompare(b.spent_on));
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["Date", "Category", "Amount (RM)", "Payment method", "Note", "Salary cycle"].map(q).join(",")];
    for (const e of rows) lines.push([e.spent_on, e.category, Number(e.amount).toFixed(2), e.payment_method, e.note, C.cycleFor(e.spent_on, hs).name].map(q).join(","));
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `bajet-tracker-${C.today()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------- auth ----------
  async function start(u) {
    user = u;
    load();
    homeCycle = null;
    listPeriod = null;
    show("home");
    sync();
  }

  function stop() {
    user = null;
    state = null;
    $("syncBadge").hidden = true;
    show("login");
  }

  async function login(ev) {
    ev.preventDefault();
    const msg = $("loginMsg");
    msg.textContent = "Signing in…";
    const { data, error } = await client.auth.signInWithPassword({ email: $("loginEmail").value.trim(), password: $("loginPassword").value });
    if (error) { msg.textContent = error.message; return; }
    msg.textContent = "";
    $("loginPassword").value = "";
    start(data.user);
  }

  async function signup() {
    const msg = $("loginMsg");
    const email = $("loginEmail").value.trim();
    const password = $("loginPassword").value;
    if (!email || password.length < 6) { msg.textContent = "Enter an email and a password of 6 or more characters."; return; }
    msg.textContent = "Creating account…";
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) { msg.textContent = error.message; return; }
    if (data.session) { msg.textContent = ""; start(data.user); }
    else msg.textContent = "Account created. Open the confirmation email, then sign in here.";
  }

  async function logout() {
    const n = pendingCount();
    if (n && !confirm(`${n} change(s) are not synced yet and will be lost. Sign out?`)) return;
    if (!n && !confirm("Sign out?")) return;
    localStorage.removeItem(storeKey());
    await client.auth.signOut();
    stop();
  }

  // ---------- events ----------
  function bind() {
    $("loginForm").addEventListener("submit", login);
    $("signupBtn").addEventListener("click", signup);
    $("logoutBtn").addEventListener("click", logout);
    $("syncNowBtn").addEventListener("click", () => sync());
    $("syncBadge").addEventListener("click", () => sync());
    $("exportBtn").addEventListener("click", exportCsv);
    $("fab").addEventListener("click", () => openDialog(null));
    $("expenseForm").addEventListener("submit", saveDialog);
    $("fAmount").addEventListener("input", () => $("fAmount").setCustomValidity(""));
    $("dlgCancel").addEventListener("click", () => $("expenseDialog").close());
    $("dlgDelete").addEventListener("click", deleteExpense);

    for (const b of document.querySelectorAll(".tabbar button")) b.addEventListener("click", () => show(b.dataset.view));
    for (const b of document.querySelectorAll("[data-shift]")) b.addEventListener("click", () => {
      homeCycle = C.shiftCycle(homeCycle, Number(b.dataset.shift), holidaySet());
      renderHome();
    });
    for (const b of document.querySelectorAll(".segmented button")) b.addEventListener("click", () => { listMode = b.dataset.mode; renderList(); });
    for (const b of document.querySelectorAll("[data-lshift]")) b.addEventListener("click", () => {
      const n = Number(b.dataset.lshift);
      listPeriod = Object.assign(listMode === "cycle" ? C.shiftCycle(listPeriod, n, holidaySet()) : C.shiftMonth(listPeriod, n), { mode: listMode });
      renderList();
    });

    document.addEventListener("click", (ev) => {
      const li = ev.target.closest(".entries li[data-id]");
      if (li && !ev.target.closest("button")) openDialog(li.dataset.id);
      const dc = ev.target.closest("[data-delcat]");
      if (dc) deleteCategory(dc.dataset.delcat);
      const dh = ev.target.closest("[data-delhol]");
      if (dh) deleteHoliday(dh.dataset.delhol);
    });

    $("catForm").addEventListener("submit", (ev) => { ev.preventDefault(); addCategory($("catName").value.trim()); $("catName").value = ""; });
    $("holYear").addEventListener("change", renderSettings);
    $("holForm").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const day = $("holDate").value;
      const name = $("holName").value.trim();
      if (!day || !name) return;
      const existing = Object.values(state.holidays).find((h) => h.day === day);
      putLocal("holidays", Object.assign({}, existing || { id: uuid() }, { day, name, deleted: false }));
      $("holYear").value = day.slice(0, 4);
      $("holName").value = "";
      renderSettings();
      toast("Holiday added");
    });

    window.addEventListener("online", () => { renderBadge(); sync(); });
    window.addEventListener("offline", renderBadge);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
    setInterval(() => { if (!document.hidden) sync(); }, 60000);
  }

  async function ensureSeededCategories() {
    // Before the first sync seeds categories, edits must start from the defaults.
    if (active("categories").length || state.seeded.categories) return;
    for (const name of DEFAULT_CATEGORIES) {
      const id = await stableId(user.id + ":cat:" + name.toLowerCase());
      putRaw("categories", { id, name, deleted: false });
    }
    state.seeded.categories = true;
    save();
  }

  async function addCategory(name) {
    if (!name) return;
    await ensureSeededCategories();
    const all = Object.values(state.categories);
    const same = all.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (same && !same.deleted) { toast("Category already exists"); return; }
    putLocal("categories", Object.assign({}, same || { id: uuid() }, { name, deleted: false }));
    toast("Category added");
  }

  async function deleteCategory(name) {
    if (!confirm(`Delete category "${name}"? Old expenses keep this name.`)) return;
    await ensureSeededCategories();
    const c = Object.values(state.categories).find((x) => x.name === name && !x.deleted);
    if (c) putLocal("categories", Object.assign({}, c, { deleted: true }));
  }

  function deleteHoliday(id) {
    const h = state.holidays[id];
    if (!h || !confirm(`Delete holiday "${h.name}"?`)) return;
    putLocal("holidays", Object.assign({}, h, { deleted: true }));
  }

  // ---------- boot ----------
  async function boot() {
    bind();
    if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(console.error);
    const cfg = window.BAJET_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { show("setup"); return; }
    client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    client.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT" && user) stop(); });
    const { data } = await client.auth.getSession();
    if (data.session) start(data.session.user);
    else show("login");
  }

  // Exposed for tests in the browser console.
  window.BajetApp = { get state() { return state; }, sync };
  boot();
})();
