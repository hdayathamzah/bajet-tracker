// Bajet Tracker — offline-first expense tracker synced with Supabase.
(function () {
  "use strict";
  const C = window.BajetCycle;
  // Change this number with each release. Keep it the same as CACHE in sw.js.
  const APP_VERSION = "6 · 28 Dec 2026";
  const TABLES = ["expenses", "categories", "holidays", "incomes", "fixed_payments"];
  const PAYMENT_METHODS = ["Cash", "CIMB (salary)", "Maybank", "Maybank Ikhwan card", "Affin card", "SPayLater", "TNG eWallet", "Other e-wallet"];
  // Cards: [payment method, subcategory under the transfer category "Card payment"]
  const CARDS = [["Maybank Ikhwan card", "Maybank Ikhwan"], ["Affin card", "Affin"], ["SPayLater", "SPayLater"]];
  const CARD_METHODS = new Set(CARDS.map((c) => c[0]));
  // Default two-level category tree: [main, [subcategories]]
  const TREE = {
    expense: [
      ["Housing", ["Home loan", "Maintenance fee", "Fire insurance", "Cukai Taksiran (MP Sepang)", "Repairs"]],
      ["Utilities", ["TNB", "Air Selangor", "Home internet", "Phone top-up", "Others"]],
      ["Subscriptions", ["Netflix", "YouTube (sharing)"]],
      ["Debt", ["PTPTN", "Affin installment"]],
      ["Takaful", ["Personal takaful"]],
      ["Family", ["Money to wife", "Money to parents"]],
      ["Children", ["Kindergarten", "Child needs"]],
      ["Groceries", ["Kitchen groceries", "Paid back to wife"]],
      ["Food", ["Eating out", "Breakfast & drinks"]],
      ["Car", ["Petrol", "Service", "Car insurance & road tax", "Toll & parking"]],
      ["Shopping", ["Shopee", "Pinduoduo", "Other online", "In-store"]],
      ["Health", []], ["Entertainment", []], ["Sedekah", []], ["Others", []],
    ],
    transfer: [
      ["Card payment", ["Maybank Ikhwan", "Affin", "SPayLater"]],
      ["E-wallet top-up", ["TNG eWallet", "Other e-wallet"]],
      ["Savings", ["Tabung Haji", "ASB", "Savings account"]],
    ],
  };
  // Old flat categories -> new [main, sub]
  const OLD_MAP = { Food: ["Food", "Eating out"], Bills: ["Utilities", "Others"], Fuel: ["Car", "Petrol"], Transport: ["Car", "Toll & parking"], Shopping: ["Shopping", "In-store"] };
  // Default fixed payments: [name, main, sub, frequency (months), start month, due day]
  const DEFAULT_FIXED = [
    ["Home loan", "Housing", "Home loan", 1, null, null],
    ["Maintenance fee", "Housing", "Maintenance fee", 1, null, null],
    ["Fire insurance", "Housing", "Fire insurance", 12, null, null],
    ["Cukai Taksiran (MP Sepang)", "Housing", "Cukai Taksiran (MP Sepang)", 6, 2, 28],
    ["PTPTN", "Debt", "PTPTN", 1, null, null],
    ["Affin installment", "Debt", "Affin installment", 1, null, null, "Affin card"],
    ["Personal takaful", "Takaful", "Personal takaful", 1, null, null],
    ["Kindergarten", "Children", "Kindergarten", 1, null, null],
    ["Money to wife", "Family", "Money to wife", 1, null, null],
    ["Money to parents", "Family", "Money to parents", 1, null, null],
    ["TNB", "Utilities", "TNB", 1, null, null],
    ["Air Selangor", "Utilities", "Air Selangor", 1, null, null],
    ["Home internet", "Utilities", "Home internet", 1, null, null],
    ["Phone top-up", "Utilities", "Phone top-up", 1, null, null],
    ["Netflix", "Subscriptions", "Netflix", 1, null, null],
    ["YouTube (sharing)", "Subscriptions", "YouTube (sharing)", 3, null, null],
    ["Car insurance & road tax", "Car", "Car insurance & road tax", 12, null, null],
  ];
  const FREQ_LABEL = { 1: "Monthly", 3: "Every 3 months", 6: "Every 6 months", 12: "Yearly" };
  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // Column defaults, so every pushed row has every column.
  const COLS = {
    expenses: { subcategory: null, entry_type: "expense", fixed_id: null, payment_method: null, note: null },
    categories: { kind: "expense", parent: null },
    incomes: { period: null, type: null, gross: null, total_deduction: null, lines: [], note: null, file_path: null },
    fixed_payments: { subcategory: null, amount: null, frequency: 1, start_month: null, due_day: null, payment_method: null },
    holidays: {},
  };
  const DEFAULT_INCOME_TYPES = ["Side business", "Freelance/Part-time", "Rental", "Investment/Dividend", "Online selling", "Gift", "Others"];
  const P = window.BajetPayslip;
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
  let incPeriod = null;
  let yearShown = new Date().getFullYear();
  let ps = null; // payslip dialog state
  let dlgType = "expense";
  let dlgFixedId = null;
  let catKind = "expense";
  let editingFixed = null;
  const openMains = new Set();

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
    return { expenses: {}, categories: {}, holidays: {}, incomes: {}, fixed_payments: {}, outbox: {}, files: {}, lastPull: {}, seeded: {}, synced: {} };
  }
  function load() {
    try { state = Object.assign(emptyState(), JSON.parse(localStorage.getItem(storeKey())) || {}); }
    catch { state = emptyState(); }
  }
  function save() {
    try { localStorage.setItem(storeKey(), JSON.stringify(state)); }
    catch (e) { console.error(e); toast("Device storage is full. Connect to the internet to sync."); }
  }

  function putLocal(table, row) {
    row.updated_at = nowIso();
    state[table][row.id] = row;
    state.outbox[table + ":" + row.id] = { table, row };
    save();
    renderAll();
    scheduleSync(600);
  }

  const active = (table) => Object.values(state[table]).filter((r) => !r.deleted);
  const pendingCount = () => Object.keys(state.outbox).length + Object.keys(state.files || {}).length;
  const kindOf = (c) => c.kind || "expense";

  const synced = (t) => !!(state.synced && state.synced[t]);
  const entryKind = (e) => e.entry_type || "expense";
  const spendOf = (rows) => rows.filter((e) => entryKind(e) !== "transfer");
  const byName = (a, b) => (a === "Others") - (b === "Others") || a.localeCompare(b);
  const catLabel = (main, sub) => (sub ? `${main} › ${sub}` : main);

  function mainRows(kind) { return active("categories").filter((c) => kindOf(c) === kind && !c.parent).sort((a, b) => byName(a.name, b.name)); }
  function subRows(kind, main) { return active("categories").filter((c) => kindOf(c) === kind && c.parent === main).sort((a, b) => byName(a.name, b.name)); }
  function mainNames(kind = "expense") {
    const names = mainRows(kind).map((c) => c.name);
    if (names.length || synced("categories")) return names;
    if (kind === "income") return DEFAULT_INCOME_TYPES.slice();
    return (TREE[kind] || []).map((t) => t[0]).sort(byName);
  }
  function subNames(kind, main) {
    const names = subRows(kind, main).map((c) => c.name);
    if (names.length || synced("categories")) return names;
    const t = (TREE[kind] || []).find((x) => x[0] === main);
    return t ? t[1].slice().sort(byName) : [];
  }
  const categoryNames = (kind = "expense") => mainNames(kind);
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
    const errors = [];
    try {
      // 1. upload payslip PDFs saved on this device
      for (const [path, dataUrl] of Object.entries(state.files || {})) {
        try {
          const blob = await (await fetch(dataUrl)).blob();
          const { error } = await client.storage.from("payslips").upload(path, blob, { upsert: true, contentType: "application/pdf" });
          if (error) throw error;
          delete state.files[path];
          save();
        } catch (e) { errors.push("PDF: " + (e.message || e)); }
      }
      for (const table of TABLES) {
        try {
          // 2. push local changes
          const items = Object.entries(state.outbox).filter(([, v]) => v.table === table);
          if (items.length) {
            const rows = items.map(([, v]) => {
              const r = Object.assign({}, v.row, { user_id: user.id });
              delete r.updated_at; delete r.created_at;
              for (const [k, d] of Object.entries(COLS[table] || {})) {
                if (r[k] == null) r[k] = d;
              }
              return r;
            });
            const { error } = await client.from(table).upsert(rows);
            if (error) throw error;
            for (const [k, v] of items) if (state.outbox[k] === v) delete state.outbox[k];
            save();
          }
          // 3. pull server changes
          let since = state.lastPull[table] || "1970-01-01T00:00:00Z";
          for (;;) {
            const { data, error } = await client.from(table).select("*")
              .gt("updated_at", since).order("updated_at", { ascending: true }).limit(1000);
            if (error) throw error;
            for (const row of data) {
              for (const f of ["amount", "gross", "total_deduction"]) if (row[f] != null) row[f] = Number(row[f]);
              if (!state.outbox[table + ":" + row.id]) state[table][row.id] = row;
              since = row.updated_at;
            }
            state.lastPull[table] = since;
            if (data.length < 1000) break;
          }
          state.synced = state.synced || {};
          state.synced[table] = true;
        } catch (e) { errors.push(table + ": " + (e.message || e)); }
      }
      save();
      await seedIfEmpty();
    } catch (e) {
      errors.push(e.message || String(e));
    } finally {
      if (errors.length) { console.error(errors); syncError = errors.join("; "); }
      syncing = false;
      renderAll();
      if (pendingCount() && !syncError) scheduleSync(500);
    }
  }

  // Copy default categories and holidays once, after a pull shows the account has none.
  const hasMeta = (name) => Object.values(state.categories).some((c) => c.kind === "meta" && c.name === name);
  async function putMeta(name) {
    putRaw("categories", { id: await stableId(user.id + ":meta:" + name), name, kind: "meta", parent: null, deleted: false });
  }

  // Build the two-level tree once per account, and move old flat entries into it.
  async function migrateTree() {
    const all = Object.values(state.categories);
    for (const kind of ["expense", "transfer"]) {
      for (const [main, subs] of TREE[kind]) {
        if (!all.some((c) => kindOf(c) === kind && !c.parent && c.name === main)) {
          putRaw("categories", { id: await stableId(`${user.id}:tree:${kind}:${main}`), name: main, kind, parent: null, deleted: false });
        }
        for (const sub of subs) {
          if (!all.some((c) => kindOf(c) === kind && c.parent === main && c.name === sub)) {
            putRaw("categories", { id: await stableId(`${user.id}:tree:${kind}:${main}:${sub}`), name: sub, kind, parent: main, deleted: false });
          }
        }
      }
    }
    for (const name of ["Bills", "Fuel", "Transport"]) {
      const c = all.find((x) => kindOf(x) === "expense" && !x.parent && x.name === name && !x.deleted);
      if (c) putRaw("categories", Object.assign({}, c, { deleted: true }));
    }
    for (const e of active("expenses")) {
      if (!e.subcategory && entryKind(e) === "expense" && OLD_MAP[e.category]) {
        const [m, sb] = OLD_MAP[e.category];
        putRaw("expenses", Object.assign({}, e, { category: m, subcategory: sb, entry_type: "expense" }));
      }
    }
  }

  // Rename a subcategory and every entry and fixed payment that uses it.
  function renameSubRaw(kind, main, oldName, newName) {
    const c = active("categories").find((x) => kindOf(x) === kind && x.parent === main && x.name === oldName);
    const exists = active("categories").some((x) => kindOf(x) === kind && x.parent === main && x.name === newName);
    if (c && !exists) putRaw("categories", Object.assign({}, c, { name: newName }));
    else if (c && exists) putRaw("categories", Object.assign({}, c, { deleted: true }));
    for (const e of active("expenses")) {
      if (entryKind(e) === kind && e.category === main && e.subcategory === oldName) putRaw("expenses", Object.assign({}, e, { subcategory: newName }));
    }
    if (kind === "expense") for (const f of active("fixed_payments")) {
      if (f.category === main && f.subcategory === oldName) putRaw("fixed_payments", Object.assign({}, f, { subcategory: newName }));
    }
  }

  // v3: Affin card is only for installments; Maybank Ikhwan is the daily card.
  function migrateCards() {
    renameSubRaw("expense", "Debt", "Credit card installment", "Affin installment");
    renameSubRaw("transfer", "Card payment", "Credit card", "Maybank Ikhwan");
    for (const f of active("fixed_payments")) {
      if (f.name === "Credit card installment") {
        putRaw("fixed_payments", Object.assign({}, f, { name: "Affin installment", subcategory: "Affin installment", payment_method: f.payment_method || "Maybank" }));
      }
    }
  }

  // v4: one rule for all cards. Affin charges are expenses with payment method "Affin card".
  async function migrateCardsV4() {
    if (!active("categories").some((c) => kindOf(c) === "transfer" && c.parent === "Card payment" && c.name === "Affin")) {
      putRaw("categories", { id: await stableId(`${user.id}:tree:transfer:Card payment:Affin`), name: "Affin", kind: "transfer", parent: "Card payment", deleted: false });
    }
    for (const f of active("fixed_payments")) {
      if (f.name === "Affin installment" && (!f.payment_method || f.payment_method === "Maybank")) {
        putRaw("fixed_payments", Object.assign({}, f, { payment_method: "Affin card" }));
      }
    }
  }

  async function seedIfEmpty() {
    let changed = false;
    if (synced("categories") && synced("expenses") && !hasMeta("tree-v2")) {
      await migrateTree();
      await putMeta("tree-v2");
      changed = true;
    }
    if (synced("categories") && synced("fixed_payments") && !hasMeta("fixed-v1")) {
      if (!Object.keys(state.fixed_payments).length) {
        for (const [name, category, subcategory, frequency, start_month, due_day, method] of DEFAULT_FIXED) {
          const id = await stableId(user.id + ":fix:" + name.toLowerCase());
          putRaw("fixed_payments", { id, name, category, subcategory, amount: null, frequency, start_month, due_day, payment_method: method || null, deleted: false });
        }
      }
      await putMeta("fixed-v1");
      changed = true;
    }
    if (synced("categories") && synced("expenses") && synced("fixed_payments") && hasMeta("tree-v2") && hasMeta("fixed-v1") && !hasMeta("cards-v3")) {
      migrateCards();
      await putMeta("cards-v3");
      changed = true;
    }
    if (hasMeta("cards-v3") && !hasMeta("cards-v4")) {
      await migrateCardsV4();
      await putMeta("cards-v4");
      changed = true;
    }
    if (!state.seeded.incomeTypes && state.synced && state.synced.categories) {
      if (!active("categories").some((c) => kindOf(c) === "income")) {
        for (const name of DEFAULT_INCOME_TYPES) {
          const id = await stableId(user.id + ":inc:" + name.toLowerCase());
          putRaw("categories", { id, name, kind: "income", parent: null, deleted: false });
        }
      }
      state.seeded.incomeTypes = true;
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
    const loggedIn = ["home", "list", "income", "year", "settings"].includes(name);
    $("tabbar").hidden = !loggedIn;
    $("fab").hidden = !loggedIn || !["home", "list"].includes(name);
    for (const b of document.querySelectorAll(".tabbar button")) b.classList.toggle("active", b.dataset.view === name);
    renderAll();
  }

  const dateOf = (r) => r.spent_on || r.received_on;
  function inRange(rows, p) { return rows.filter((e) => dateOf(e) >= p.start && dateOf(e) <= p.end); }
  const linesOf = (r, section) => (r.lines || []).filter((l) => l.section === section);
  function asbOf(rows) {
    let s = 0;
    for (const r of rows) for (const l of linesOf(r, "deduction")) if (P.classify(l.name) === "asb") s += Number(l.amount);
    return s;
  }
  const periodName = (p) => { if (!p) return ""; const [y, m] = p.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleString("en-GB", { month: "long", year: "numeric" }); };
  function sortEntries(rows) {
    return rows.sort((a, b) => b.spent_on.localeCompare(a.spent_on) || String(b.created_at || b.updated_at).localeCompare(String(a.created_at || a.updated_at)));
  }

  function entryHtml(e, withDate) {
    const meta = [withDate ? fmtShort(e.spent_on) : null, e.payment_method, e.note].filter(Boolean).map(esc).join(" · ");
    const tr = entryKind(e) === "transfer";
    return `<li data-id="${esc(e.id)}"><div><strong>${esc(catLabel(e.category, e.subcategory))}${tr ? '<span class="tag">Transfer</span>' : ""}</strong><small>${meta}</small></div><span class="amt${tr ? " muted" : ""}">${money(e.amount)}</span></li>`;
  }

  // ---------- fixed payments ----------
  // Due dates of a fixed payment inside [start, end].
  function dueDates(f, start, end) {
    const freq = Number(f.frequency) || 1;
    if (freq === 1 && !f.due_day) return [start];
    if (freq > 1 && !f.start_month) return [];
    const out = [];
    const s = C.fromStr(start);
    for (let k = -1; k < 3; k++) {
      const d0 = new Date(s.getFullYear(), s.getMonth() + k, 1);
      const M = d0.getMonth() + 1;
      if (freq > 1 && (((M - f.start_month) % freq) + freq) % freq !== 0) continue;
      const dim = new Date(d0.getFullYear(), M, 0).getDate();
      const ds = C.toStr(new Date(d0.getFullYear(), M - 1, Math.min(f.due_day || 1, dim)));
      if (ds >= start && ds <= end && !out.includes(ds)) out.push(ds);
    }
    return out;
  }
  // The expense that paid this due date, if any.
  function paymentFor(f, due, cycle) {
    const freq = Number(f.frequency) || 1;
    const from = freq === 1 ? cycle.start : C.addDays(due, -45);
    const to = freq === 1 ? cycle.end : C.addDays(due, 31);
    return active("expenses").find((e) => e.fixed_id === f.id && e.spent_on >= from && e.spent_on <= to);
  }
  function freqText(f) {
    const freq = Number(f.frequency) || 1;
    let t = FREQ_LABEL[freq] || "Monthly";
    if (freq > 1) {
      if (!f.start_month) t += " · month not set";
      else {
        const ms = [];
        for (let m = f.start_month; ms.length < 12 / freq; m = ((m - 1 + freq) % 12) + 1) ms.push(MONTH_SHORT[m - 1]);
        t += " (" + ms.join(", ") + ")";
      }
    }
    return t + (f.due_day ? " · day " + f.due_day : " · any day");
  }

  // Unpaid card bills: card charges minus card statement transfers (all time).
  function renderCards() {
    const all = active("expenses");
    const sumOf = (arr) => arr.reduce((s2, e) => s2 + Number(e.amount), 0);
    let totalOwed = 0;
    const lines = [];
    for (const [method, sub] of CARDS) {
      const charged = sumOf(spendOf(all).filter((e) => e.payment_method === method));
      const paid = sumOf(all.filter((e) => entryKind(e) === "transfer" && e.category === "Card payment" && e.subcategory === sub));
      if (!charged && !paid) continue;
      const owed = Math.round((charged - paid) * 100) / 100;
      if (owed > 0) totalOwed += owed;
      const right = owed > 0
        ? `<button type="button" class="primary small-btn" data-cardpay="${esc(sub)}" data-owed="${owed}">Pay ${money(owed)}</button>`
        : owed < 0 ? `<span class="muted small">Paid ${money(-owed)} more</span>` : `<span class="tick">✓</span>`;
      lines.push(`<li><div><strong>${esc(sub)}</strong><small>Charged ${money(charged)} · Paid ${money(paid)}</small></div>${right}</li>`);
    }
    $("cardsCard").hidden = !lines.length;
    $("cardsTotal").textContent = totalOwed ? `· ${money(totalOwed)} to pay` : "· all paid";
    $("cardsList").innerHTML = lines.join("");
  }

  function renderDue(c) {
    const fixed = active("fixed_payments");
    const today = C.today();
    // Reminder: payments every 3, 6 or 12 months, due in the next 7 days.
    const soon = [];
    const win = { start: today, end: C.addDays(today, 7) };
    for (const f of fixed) {
      if ((Number(f.frequency) || 1) < 3) continue;
      for (const d of dueDates(f, win.start, win.end)) if (!paymentFor(f, d, win)) soon.push({ f, d });
    }
    const rem = $("dueReminder");
    rem.hidden = !soon.length;
    rem.innerHTML = soon.map(({ f, d }) => {
      const n = C.daysBetween(today, d);
      return `Reminder: <strong>${esc(f.name)}</strong>${f.amount != null ? " (" + money(f.amount) + ")" : ""} is due on ${fmtDay(d)}, ${n === 0 ? "today" : "in " + n + (n === 1 ? " day" : " days")}.`;
    }).join("<br>");

    const items = [];
    for (const f of fixed) for (const d of dueDates(f, c.start, c.end)) items.push({ f, d, paid: paymentFor(f, d, c) });
    items.sort((a, b) => a.d.localeCompare(b.d) || a.f.name.localeCompare(b.f.name));
    $("dueCard").hidden = !fixed.length;
    const left = items.filter((i) => !i.paid).reduce((s, i) => s + Number(i.f.amount || 0), 0);
    $("dueLeft").textContent = items.length ? `· ${money(left)} left to pay` : "";
    $("dueList").innerHTML = items.length ? items.map(({ f, d, paid }) => {
      const when = (Number(f.frequency) || 1) === 1 && !f.due_day ? "This cycle" : fmtDay(d);
      return `<li class="${paid ? "paid" : ""}"><div><strong>${esc(f.name)}</strong><small>${when}${paid ? " · Paid " + money(paid.amount) : ""}</small></div>` +
        (paid ? `<span class="tick">✓</span>` : `<button type="button" class="primary small-btn" data-pay="${esc(f.id)}">Pay${f.amount != null ? " " + money(f.amount) : ""}</button>`) + `</li>`;
    }).join("") : `<li class="muted">Nothing is due in this cycle.</li>`;
  }

  function renderHome() {
    const hs = holidaySet();
    if (!homeCycle) homeCycle = C.cycleFor(C.today(), hs);
    else homeCycle = C.cycleOf(homeCycle.year, homeCycle.month0, hs);
    const c = homeCycle;
    const today = C.today();
    $("homeCycleName").textContent = c.name;
    $("homeCycleRange").textContent = `${fmtDay(c.start)} – ${fmtDay(c.end)}`;

    const rows = spendOf(inRange(active("expenses"), c));
    const total = rows.reduce((s, e) => s + Number(e.amount), 0);
    $("statTotal").textContent = money(total);
    renderDue(c);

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

    const inc = inRange(active("incomes"), c);
    const income = inc.reduce((s, r) => s + Number(r.amount), 0);
    const asb = asbOf(inc);
    const balance = income - total;
    $("statIncome").textContent = money(income);
    // Money left: income - spending paid from cash, bank or e-wallet - card statements paid - savings.
    const sumOf = (arr) => arr.reduce((s2, e) => s2 + Number(e.amount), 0);
    const cycleTr = inRange(active("expenses"), c).filter((e) => entryKind(e) === "transfer");
    const left = income - sumOf(rows.filter((e) => !CARD_METHODS.has(e.payment_method)))
      - sumOf(cycleTr.filter((e) => e.category === "Card payment")) - sumOf(cycleTr.filter((e) => e.category === "Savings"));
    $("statLeft").textContent = money(left);
    $("statLeft").className = left < 0 ? "neg" : "";
    renderCards();
    const base = income + asb;
    $("statSaved").textContent = base > 0 ? Math.round(((balance + asb) / base) * 100) + "%" : "—";

    const byCat = {};
    for (const e of rows) {
      const m = (byCat[e.category] = byCat[e.category] || { v: 0, subs: {} });
      m.v += Number(e.amount);
      const sk = e.subcategory || "(no subcategory)";
      m.subs[sk] = (m.subs[sk] || 0) + Number(e.amount);
    }
    const cats = Object.entries(byCat).sort((a, b) => b[1].v - a[1].v);
    const max = cats.length ? cats[0][1].v : 1;
    const bar = (cls, name, v, attr = "") => `<div class="bar-row ${cls}" ${attr}><span class="bar-name">${esc(name)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, (v / max) * 100)}%"></div></div><span class="bar-val">${money(v)}<small>${Math.round((v / total) * 100)}%</small></span></div>`;
    $("catChart").innerHTML = cats.length
      ? cats.map(([name, m]) => bar("main", (openMains.has(name) ? "▾ " : "▸ ") + name, m.v, `data-main="${esc(name)}"`) +
          (openMains.has(name) ? Object.entries(m.subs).sort((a, b) => b[1] - a[1]).map(([sn, sv]) => bar("sub", sn, sv)).join("") : "")).join("")
      : `<p class="muted">No expenses in this cycle.</p>`;

    const recent = sortEntries(active("expenses")).slice(0, 10);
    $("recentList").innerHTML = recent.length ? recent.map((e) => entryHtml(e, true)).join("") : `<li class="muted">No entries yet. Tap + to add one.</li>`;
  }

  function renderList() {
    const hs = holidaySet();
    for (const b of document.querySelectorAll("[data-mode]")) b.classList.toggle("active", b.dataset.mode === listMode);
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
    $("listTotal").textContent = money(spendOf(rows).reduce((s, e) => s + Number(e.amount), 0));
    const trSum = rows.filter((e) => entryKind(e) === "transfer").reduce((s, e) => s + Number(e.amount), 0);
    $("listTransfers").textContent = trSum ? `· transfers ${money(trSum)} not counted` : "";
    const groups = {};
    for (const e of rows) (groups[e.spent_on] = groups[e.spent_on] || []).push(e);
    $("listGroups").innerHTML = rows.length
      ? Object.entries(groups).map(([day, list]) => {
          const sum = spendOf(list).reduce((s, e) => s + Number(e.amount), 0);
          return `<div class="card"><div class="group-head"><span>${fmtDay(day)}</span><span>${money(sum)}</span></div><ul class="entries">${list.map((e) => entryHtml(e, false)).join("")}</ul></div>`;
        }).join("")
      : `<div class="card muted">No expenses in this period.</div>`;
  }

  function renderSettings() {
    $("accountEmail").textContent = user ? "Signed in as " + user.email : "";
    $("appVersion").textContent = "Bajet Tracker version " + APP_VERSION;
    renderCatTree();
    renderFixedList();
    $("incTypeList").innerHTML = categoryNames("income").map((n) => `<li>${esc(n)}<button type="button" data-delcat="${esc(n)}" data-kind="income" aria-label="Delete ${esc(n)}">×</button></li>`).join("");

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

  function renderIncome() {
    const hs = holidaySet();
    incPeriod = incPeriod ? C.cycleOf(incPeriod.year, incPeriod.month0, hs) : C.cycleFor(C.today(), hs);
    $("incPeriodName").textContent = incPeriod.name;
    $("incPeriodRange").textContent = `${fmtDay(incPeriod.start)} – ${fmtDay(incPeriod.end)}`;
    const rows = inRange(active("incomes"), incPeriod).sort((a, b) => b.received_on.localeCompare(a.received_on));
    $("incTotal").textContent = money(rows.reduce((s, r) => s + Number(r.amount), 0));
    $("incList").innerHTML = rows.length ? rows.map((r) => {
      const title = r.kind === "salary" ? "Salary · " + periodName(r.period) : r.type;
      const meta = [fmtShort(r.received_on), r.kind === "salary" && r.gross != null ? "Gross " + money(r.gross) : null, r.file_path ? "PDF" : null, r.note]
        .filter(Boolean).map(esc).join(" · ");
      return `<li data-inc="${esc(r.id)}"><div><strong>${esc(title)}</strong><small>${meta}</small></div><span class="amt pos">${money(r.amount)}</span></li>`;
    }).join("") : `<li class="muted">No income in this cycle. Tap + Payslip or + Other income.</li>`;
  }

  function renderYear() {
    const y = String(yearShown);
    $("yearName").textContent = y;
    const inc = active("incomes").filter((r) => r.received_on.startsWith(y + "-"));
    const slips = inc.filter((r) => r.kind === "salary");
    const others = inc.filter((r) => r.kind === "other");
    const allExp = active("expenses").filter((e) => e.spent_on.startsWith(y + "-"));
    const exp = spendOf(allExp);
    const trs = allExp.filter((e) => entryKind(e) === "transfer");
    const byMain = {}, byTr = {};
    for (const e of exp) byMain[e.category] = (byMain[e.category] || 0) + Number(e.amount);
    for (const e of trs) { const k = catLabel(e.category, e.subcategory); byTr[k] = (byTr[k] || 0) + Number(e.amount); }
    const sum = (arr, f) => arr.reduce((s, r) => s + Number(f(r) || 0), 0);

    const groups = { epf: 0, socso: 0, eis: 0, pcb: 0, zakat: 0, asb: 0 };
    const otherDed = {};
    const earn = {};
    for (const r of slips) {
      for (const l of linesOf(r, "earning")) earn[l.name] = (earn[l.name] || 0) + Number(l.amount);
      for (const l of linesOf(r, "deduction")) {
        const g = P.classify(l.name);
        if (g) groups[g] += Number(l.amount); else otherDed[l.name] = (otherDed[l.name] || 0) + Number(l.amount);
      }
    }
    const byType = {};
    for (const r of others) byType[r.type] = (byType[r.type] || 0) + Number(r.amount);

    const gross = sum(slips, (r) => r.gross), net = sum(slips, (r) => r.amount);
    const otherTotal = sum(others, (r) => r.amount), spent = sum(exp, (e) => e.amount);
    const li = (k, v, cls = "") => `<li class="${cls}"><span>${esc(k)}</span><span>${money(v)}</span></li>`;
    const kvSorted = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => li(k, v, "sub")).join("");

    $("yearBody").innerHTML = `
      <div class="card"><h3>Salary (${slips.length} payslip${slips.length === 1 ? "" : "s"})</h3><ul class="kv">
        ${li("Gross earning", gross, "total")}${kvSorted(earn)}
        ${li("Nett pay received", net, "total")}
      </ul></div>
      <div class="card"><h3>Deductions (for e-Filing)</h3><ul class="kv">
        ${li("EPF (employee)", groups.epf)}${li("SOCSO + SKBBK (employee)", groups.socso)}${li("EIS (employee)", groups.eis)}
        ${li("PCB / Income tax paid", groups.pcb)}${li("Zakat", groups.zakat)}${li("ASB (savings)", groups.asb)}
        ${Object.keys(otherDed).length ? kvSorted(otherDed) : ""}
      </ul><p class="muted small">Zakat paid through salary can reduce your income tax. PCB is tax already paid.</p></div>
      <div class="card"><h3>Other income</h3><ul class="kv">
        ${others.length ? kvSorted(byType) : `<li class="muted">No other income this year.</li>`}
        ${li("Total other income", otherTotal, "total")}
      </ul></div>
      <div class="card"><h3>Expenses by category</h3><ul class="kv">
        ${exp.length ? kvSorted(byMain) : `<li class="muted">No expenses this year.</li>`}
        ${li("Total expenses", spent, "total")}
      </ul></div>
      <div class="card"><h3>Transfers (not spending)</h3><ul class="kv">
        ${trs.length ? kvSorted(byTr) : `<li class="muted">No transfers this year.</li>`}
      </ul></div>
      <div class="card"><h3>Year balance</h3><ul class="kv">
        ${li("Income received (nett pay + other)", net + otherTotal)}${li("Expenses", spent)}
        ${li("Balance", net + otherTotal - spent, "total")}${li("Plus ASB savings", groups.asb, "sub")}
      </ul></div>`;
  }

  function renderAll() {
    if (!user || !state) return;
    renderBadge();
    if (view === "home") renderHome();
    else if (view === "list") renderList();
    else if (view === "income") renderIncome();
    else if (view === "year") renderYear();
    else if (view === "settings") renderSettings();
  }

  // ---------- expense dialog ----------
  const opt = (n, label) => `<option value="${esc(n)}">${esc(label ?? n)}</option>`;
  function fillPayments(sel, value, emptyLabel = "—") {
    const list = PAYMENT_METHODS.slice();
    if (value && !list.includes(value)) list.push(value);
    sel.innerHTML = opt("", emptyLabel) + list.map((n) => opt(n)).join("");
    sel.value = value || "";
  }
  function fillCats(catSel, subSel, kind, main, sub) {
    const ms = mainNames(kind);
    if (main && !ms.includes(main)) ms.push(main);
    catSel.innerHTML = ms.map((n) => opt(n)).join("");
    catSel.value = main && ms.includes(main) ? main : ms[0] || "";
    fillSubs(subSel, kind, catSel.value, sub);
  }
  function fillSubs(subSel, kind, main, sub) {
    const ss = subNames(kind, main);
    if (sub && !ss.includes(sub)) ss.push(sub);
    subSel.innerHTML = opt("", "—") + ss.map((n) => opt(n)).join("");
    subSel.value = sub || "";
    subSel.closest("label").hidden = !ss.length;
  }
  function setDlgType(t, keepCat) {
    dlgType = t;
    for (const b of document.querySelectorAll("#dlgType button")) b.classList.toggle("active", b.dataset.et === t);
    $("dlgTypeHelp").hidden = t !== "transfer";
    $("dlgTitle").textContent = (editingId ? "Edit " : "Add ") + (t === "transfer" ? "transfer" : "expense");
    if (!keepCat) {
      const last = JSON.parse(localStorage.getItem("bajet:last:" + t) || "null");
      const dflt = t === "expense" ? ["Food", "Eating out"] : ["Card payment", "Maybank Ikhwan"];
      const [m, sb] = last || dflt;
      fillCats($("fCategory"), $("fSub"), t, m, sb);
    }
  }

  // preset: {category, subcategory, amount, payment_method, note, fixedId}
  function openDialog(id, preset) {
    editingId = id || null;
    const e = id ? state.expenses[id] : null;
    dlgFixedId = e ? e.fixed_id || null : (preset && preset.fixedId) || null;
    $("dlgDelete").hidden = !e;
    const t = e ? entryKind(e) : (preset && preset.type) || "expense";
    setDlgType(t, true);
    const src = e || preset || null;
    if (src) fillCats($("fCategory"), $("fSub"), t, src.category, src.subcategory);
    else setDlgType(t, false);
    $("fAmount").value = src && src.amount != null ? Number(src.amount).toFixed(2) : "";
    $("fDate").value = e ? e.spent_on : C.today();
    fillPayments($("fPayment"), src ? src.payment_method : localStorage.getItem("bajet:lastPay"));
    $("fNote").value = src ? (src.note || "") : "";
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
      subcategory: $("fSub").value || null,
      entry_type: dlgType,
      fixed_id: dlgFixedId,
      payment_method: $("fPayment").value || null,
      note: $("fNote").value.trim() || null,
      deleted: false,
    });
    if (!dlgFixedId) localStorage.setItem("bajet:last:" + dlgType, JSON.stringify([row.category, row.subcategory]));
    localStorage.setItem("bajet:lastPay", row.payment_method || "");
    putLocal("expenses", row);
    const f = dlgFixedId ? state.fixed_payments[dlgFixedId] : null;
    $("expenseDialog").close();
    if (f && f.amount == null) {
      putLocal("fixed_payments", Object.assign({}, f, { amount }));
      toast(`Saved. ${money(amount)} is now the amount for ${f.name}.`);
    } else toast((editingId ? "Updated: " : "Added: ") + (dlgType === "transfer" ? "transfer" : "expense"));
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
    const rows = active("expenses").concat(active("incomes")).sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["Date", "Type", "Category", "Subcategory", "Amount (RM)", "Payment method", "Note", "Salary cycle", "Gross (RM)"].map(q).join(",")];
    for (const e of rows) {
      const isInc = !e.spent_on;
      const cat = isInc ? (e.kind === "salary" ? "Salary " + periodName(e.period) : e.type) : e.category;
      const type = isInc ? "Income" : (entryKind(e) === "transfer" ? "Transfer" : "Expense");
      lines.push([dateOf(e), type, cat, isInc ? "" : e.subcategory, Number(e.amount).toFixed(2), e.payment_method, e.note,
        C.cycleFor(dateOf(e), hs).name, isInc && e.gross != null ? Number(e.gross).toFixed(2) : ""].map(q).join(","));
    }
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
    incPeriod = null;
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
    for (const b of document.querySelectorAll("[data-mode]")) b.addEventListener("click", () => { listMode = b.dataset.mode; renderList(); });
    for (const b of document.querySelectorAll("[data-lshift]")) b.addEventListener("click", () => {
      const n = Number(b.dataset.lshift);
      listPeriod = Object.assign(listMode === "cycle" ? C.shiftCycle(listPeriod, n, holidaySet()) : C.shiftMonth(listPeriod, n), { mode: listMode });
      renderList();
    });

    document.addEventListener("click", (ev) => {
      const li = ev.target.closest(".entries li[data-id]");
      if (li && !ev.target.closest("button")) openDialog(li.dataset.id);
      const dc = ev.target.closest("[data-delcat]");
      if (dc) deleteCategory(dc.dataset.delcat, dc.dataset.kind);
      const ic = ev.target.closest("#incList li[data-inc]");
      if (ic) openIncome(ic.dataset.inc);
      const dh = ev.target.closest("[data-delhol]");
      if (dh) deleteHoliday(dh.dataset.delhol);
      const cp = ev.target.closest("[data-cardpay]");
      if (cp) openDialog(null, { type: "transfer", category: "Card payment", subcategory: cp.dataset.cardpay, amount: Number(cp.dataset.owed), payment_method: "Maybank", note: "Statement" });
      const pay = ev.target.closest("[data-pay]");
      if (pay) payFixed(pay.dataset.pay);
      const mb = ev.target.closest("[data-main]");
      if (mb) { const n = mb.dataset.main; if (openMains.has(n)) openMains.delete(n); else openMains.add(n); renderHome(); }
      const rc = ev.target.closest("[data-rencat]");
      if (rc) renameCat(rc.dataset.rencat);
      const dci = ev.target.closest("[data-delcatid]");
      if (dci) deleteCatId(dci.dataset.delcatid);
      const fx = ev.target.closest("#fixedList li[data-fixed]");
      if (fx) openFixed(fx.dataset.fixed);
    });

    $("catForm").addEventListener("submit", (ev) => { ev.preventDefault(); addTreeCat($("catName").value.trim(), $("catParent").value); $("catName").value = ""; });
    for (const b of document.querySelectorAll("[data-ck]")) b.addEventListener("click", () => { catKind = b.dataset.ck; renderCatTree(); });
    for (const b of document.querySelectorAll("#dlgType button")) b.addEventListener("click", () => setDlgType(b.dataset.et, false));
    $("fCategory").addEventListener("change", () => fillSubs($("fSub"), dlgType, $("fCategory").value, null));
    bindFixed();
    $("holYear").addEventListener("change", renderSettings);
    $("incTypeForm").addEventListener("submit", (ev) => { ev.preventDefault(); addCategory($("incTypeName").value.trim(), "income"); $("incTypeName").value = ""; });
    bindIncome();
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

  function needSync() {
    if (synced("categories") && hasMeta("tree-v2")) return false;
    toast("Connect to the internet once, then edit the categories.");
    return true;
  }

  function renderCatTree() {
    for (const b of document.querySelectorAll("[data-ck]")) b.classList.toggle("active", b.dataset.ck === catKind);
    const mains = mainRows(catKind);
    $("catTree").innerHTML = mains.length ? mains.map((m) => {
      const subs = subRows(catKind, m.name);
      return `<div class="tree-main"><div class="tree-head"><strong data-rencat="${esc(m.id)}">${esc(m.name)}</strong>` +
        `<button type="button" data-delcatid="${esc(m.id)}">Delete</button></div>` +
        `<ul class="chips">${subs.map((s) => `<li><span class="chip-name" data-rencat="${esc(s.id)}">${esc(s.name)}</span><button type="button" data-delcatid="${esc(s.id)}" aria-label="Delete ${esc(s.name)}">×</button></li>`).join("")}</ul></div>`;
    }).join("") : `<p class="muted">The categories load after the first sync.</p>`;
    const sel = $("catParent");
    const cur = sel.value;
    sel.innerHTML = opt("", "Add as new main category") + mains.map((m) => opt(m.name, "Add under " + m.name)).join("");
    sel.value = mains.some((m) => m.name === cur) ? cur : "";
  }

  function addTreeCat(name, parent) {
    if (!name || needSync()) return;
    const kind = catKind;
    const same = Object.values(state.categories).find((c) => kindOf(c) === kind && (c.parent || "") === (parent || "") && c.name.toLowerCase() === name.toLowerCase());
    if (same && !same.deleted) { toast("This name already exists here"); return; }
    putLocal("categories", Object.assign({}, same || { id: uuid() }, { name, kind, parent: parent || null, deleted: false }));
    if (parent) $("catParent").value = parent;
    toast(parent ? `Added under ${parent}` : "Main category added");
  }

  function renameCat(id) {
    const c = state.categories[id];
    if (!c || needSync()) return;
    const nn = (prompt("New name:", c.name) || "").trim();
    if (!nn || nn === c.name) return;
    const kind = kindOf(c);
    if (active("categories").some((x) => kindOf(x) === kind && (x.parent || "") === (c.parent || "") && x.name.toLowerCase() === nn.toLowerCase())) { toast("This name already exists here"); return; }
    if (!c.parent) {
      for (const s of subRows(kind, c.name)) putRaw("categories", Object.assign({}, s, { parent: nn }));
      for (const e of active("expenses")) if (entryKind(e) === kind && e.category === c.name) putRaw("expenses", Object.assign({}, e, { category: nn }));
      for (const f of active("fixed_payments")) if (kind === "expense" && f.category === c.name) putRaw("fixed_payments", Object.assign({}, f, { category: nn }));
    } else {
      for (const e of active("expenses")) if (entryKind(e) === kind && e.category === c.parent && e.subcategory === c.name) putRaw("expenses", Object.assign({}, e, { subcategory: nn }));
      for (const f of active("fixed_payments")) if (kind === "expense" && f.category === c.parent && f.subcategory === c.name) putRaw("fixed_payments", Object.assign({}, f, { subcategory: nn }));
    }
    putLocal("categories", Object.assign({}, c, { name: nn }));
    toast("Renamed. Old entries use the new name.");
  }

  function deleteCatId(id) {
    const c = state.categories[id];
    if (!c || needSync()) return;
    const subs = c.parent ? [] : subRows(kindOf(c), c.name);
    const msg = subs.length ? `Delete "${c.name}" and its ${subs.length} subcategories? Old entries keep their names.` : `Delete "${c.name}"? Old entries keep this name.`;
    if (!confirm(msg)) return;
    for (const s of subs) putRaw("categories", Object.assign({}, s, { deleted: true }));
    putLocal("categories", Object.assign({}, c, { deleted: true }));
  }

  // Income types: flat list, kind = income.
  function addCategory(name, kind = "income") {
    if (!name) return;
    if (!synced("categories")) { toast("Connect to the internet once, then edit the list."); return; }
    const same = Object.values(state.categories).find((c) => kindOf(c) === kind && !c.parent && c.name.toLowerCase() === name.toLowerCase());
    if (same && !same.deleted) { toast("This name already exists"); return; }
    putLocal("categories", Object.assign({}, same || { id: uuid() }, { name, kind, parent: null, deleted: false }));
    toast("Income type added");
  }
  function deleteCategory(name, kind = "income") {
    if (!synced("categories")) { toast("Connect to the internet once, then edit the list."); return; }
    if (!confirm(`Delete "${name}"? Old entries keep this name.`)) return;
    const c = Object.values(state.categories).find((x) => x.name === name && !x.deleted && kindOf(x) === kind && !x.parent);
    if (c) putLocal("categories", Object.assign({}, c, { deleted: true }));
  }

  // ---------- fixed payments: settings ----------
  function renderFixedList() {
    const rows = active("fixed_payments").sort((a, b) => a.name.localeCompare(b.name));
    $("fixedList").innerHTML = rows.length ? rows.map((f) =>
      `<li data-fixed="${esc(f.id)}"><div><strong>${esc(f.name)}</strong><small>${esc(freqText(f))}</small></div>` +
      `<span class="amt${f.amount == null ? " muted" : ""}">${f.amount != null ? money(f.amount) : "Set amount"}</span></li>`
    ).join("") : `<li class="muted">${synced("fixed_payments") ? "No fixed payments yet." : "Fixed payments load after the first sync."}</li>`;
  }

  function openFixed(id) {
    const f = id ? state.fixed_payments[id] : null;
    editingFixed = f ? f.id : null;
    $("fxTitle").textContent = f ? "Edit fixed payment" : "Add fixed payment";
    $("fxDelete").hidden = !f;
    $("fxName").value = f ? f.name : "";
    fillCats($("fxCat"), $("fxSub"), "expense", f ? f.category : "Housing", f ? f.subcategory : null);
    $("fxAmount").value = f && f.amount != null ? Number(f.amount).toFixed(2) : "";
    $("fxFreq").value = String(f ? f.frequency || 1 : 1);
    $("fxDay").value = f && f.due_day ? f.due_day : "";
    $("fxMonth").innerHTML = opt("", "Not set") + MONTH_SHORT.map((m, i) => opt(String(i + 1), m)).join("");
    $("fxMonth").value = f && f.start_month ? String(f.start_month) : "";
    $("fxMonthLbl").hidden = $("fxFreq").value === "1";
    fillPayments($("fxPay"), f ? f.payment_method : null);
    $("fixedDialog").showModal();
  }

  function saveFixed(ev) {
    ev.preventDefault();
    const name = $("fxName").value.trim();
    if (!name) return;
    const rawAmt = $("fxAmount").value.trim();
    const amount = rawAmt ? toAmt(rawAmt) : null;
    if (rawAmt && !(amount > 0)) { $("fxAmount").setCustomValidity("Enter an amount like 1200.00, or leave it empty"); $("fxAmount").reportValidity(); return; }
    const frequency = Number($("fxFreq").value);
    const day = $("fxDay").value ? Math.max(1, Math.min(31, Number($("fxDay").value))) : null;
    const start_month = frequency > 1 && $("fxMonth").value ? Number($("fxMonth").value) : null;
    const base = editingFixed ? state.fixed_payments[editingFixed] : { id: uuid() };
    putLocal("fixed_payments", Object.assign({}, base, {
      name, category: $("fxCat").value, subcategory: $("fxSub").value || null, amount, frequency,
      start_month, due_day: day, payment_method: $("fxPay").value || null, deleted: false,
    }));
    $("fixedDialog").close();
    toast(frequency > 1 && !start_month ? "Saved. Set the first due month, so the app knows when it is due." : "Fixed payment saved");
  }

  function payFixed(id) {
    const f = state.fixed_payments[id];
    if (!f) return;
    openDialog(null, { category: f.category, subcategory: f.subcategory, amount: f.amount, payment_method: f.payment_method, note: f.name, fixedId: f.id });
  }

  function bindFixed() {
    $("addFixedBtn").addEventListener("click", () => openFixed(null));
    $("fixedForm").addEventListener("submit", saveFixed);
    $("fxCancel").addEventListener("click", () => $("fixedDialog").close());
    $("fxAmount").addEventListener("input", () => $("fxAmount").setCustomValidity(""));
    $("fxFreq").addEventListener("change", () => { $("fxMonthLbl").hidden = $("fxFreq").value === "1"; });
    $("fxCat").addEventListener("change", () => fillSubs($("fxSub"), "expense", $("fxCat").value, null));
    $("fxDelete").addEventListener("click", () => {
      const f = editingFixed ? state.fixed_payments[editingFixed] : null;
      if (!f || !confirm(`Delete the fixed payment "${f.name}"? Old expenses stay.`)) return;
      putLocal("fixed_payments", Object.assign({}, f, { deleted: true }));
      $("fixedDialog").close();
    });
  }

  function deleteHoliday(id) {
    const h = state.holidays[id];
    if (!h || !confirm(`Delete holiday "${h.name}"?`)) return;
    putLocal("holidays", Object.assign({}, h, { deleted: true }));
  }

  // ---------- income ----------
  const round2 = (n) => Math.round(n * 100) / 100;
  const ym = (y, m0) => `${y}-${String(m0 + 1).padStart(2, "0")}`;
  let editingInc = null;

  // "3,910.00" -> 3910, "12,50" -> 12.5; NaN when not a number.
  function toAmt(v) {
    let raw = String(v ?? "").trim();
    if (/^\d+,\d{1,2}$/.test(raw)) raw = raw.replace(",", ".");
    raw = raw.replace(/,/g, "");
    return /^-?\d+(\.\d{1,2})?$/.test(raw) ? round2(Number(raw)) : NaN;
  }

  function latestSlip() {
    return active("incomes").filter((r) => r.kind === "salary")
      .sort((a, b) => String(b.period).localeCompare(String(a.period)) || b.received_on.localeCompare(a.received_on))[0];
  }
  function paydayFor(period) {
    const [y, m] = period.split("-").map(Number);
    return C.payday(y, m - 1, holidaySet());
  }

  function openIncome(id) {
    const r = state.incomes[id];
    if (!r) return;
    if (r.kind === "salary") openPayslip(id); else openOther(id);
  }

  function openPayslip(id) {
    const r = id ? state.incomes[id] : null;
    const last = r ? null : latestSlip();
    let period;
    if (r) period = r.period;
    else {
      const cyc = C.cycleFor(C.today(), holidaySet());
      period = ym(cyc.year, cyc.month0);
      if (last && last.period >= period) {
        const [y, m] = last.period.split("-").map(Number);
        period = ym(new Date(y, m, 1).getFullYear(), new Date(y, m, 1).getMonth());
      }
    }
    const src = r || last;
    ps = {
      id: r ? r.id : null, file: null, slipNet: null, filePath: r ? r.file_path : null,
      lines: src ? (src.lines || []).map((l) => Object.assign({}, l)) : [{ section: "earning", name: "Basic Salary", qty: "", amount: 0 }],
    };
    $("psTitle").textContent = r ? "Edit payslip" : "Add payslip";
    $("psFile").value = "";
    $("psStatus").textContent = r
      ? (r.file_path ? "A PDF is attached. Select a new PDF to replace it." : "No PDF is attached. Select one to attach it.")
      : (last ? "The values come from your last payslip. Select the new PDF to read its values." : "Select the payslip PDF. The app reads the values.");
    $("psPeriod").value = period;
    $("psDate").value = r ? r.received_on : paydayFor(period);
    $("psNote").value = r ? (r.note || "") : "";
    $("psDelete").hidden = !r;
    $("psOpenPdf").hidden = !(r && r.file_path);
    renderLines();
    $("payslipDialog").showModal();
  }

  function renderLines() {
    for (const section of ["earning", "deduction"]) {
      const box = $(section === "earning" ? "psEarnings" : "psDeductions");
      box.innerHTML = ps.lines.map((l, i) => ({ l, i })).filter((o) => o.l.section === section).map(({ l, i }) =>
        `<div class="line" data-i="${i}"><input class="nm" value="${esc(l.name)}" placeholder="Line name" aria-label="Line name">` +
        `<input class="amt-in" inputmode="decimal" value="${isFinite(Number(l.amount)) ? Number(l.amount).toFixed(2) : esc(l.amount)}" aria-label="Amount">` +
        `<button type="button" data-delline="${i}" aria-label="Delete line">×</button>${l.qty ? `<small>Qty ${esc(l.qty)}</small>` : ""}</div>`
      ).join("") || `<p class="muted small">No lines.</p>`;
    }
    updateTotals();
  }

  function psTotals() {
    let g = 0, d = 0;
    for (const l of ps.lines) {
      const a = Number(l.amount);
      if (!isFinite(a)) continue;
      if (l.section === "earning") g += a; else d += a;
    }
    return { g: round2(g), d: round2(d), n: round2(g - d) };
  }

  function updateTotals() {
    const t = psTotals();
    $("psGross").textContent = money(t.g);
    $("psTotDed").textContent = money(t.d);
    $("psNet").textContent = money(t.n);
    const warn = $("psWarn");
    const bad = ps.lines.some((l) => !isFinite(Number(l.amount)));
    if (bad) { warn.textContent = "One line has a wrong amount. Use a number like 1234.50."; warn.hidden = false; }
    else if (ps.slipNet != null && Math.abs(t.n - ps.slipNet) > 0.005) {
      warn.textContent = `The PDF says the nett pay is ${money(ps.slipNet)}, but the lines give ${money(t.n)}. Check the lines.`;
      warn.hidden = false;
    } else warn.hidden = true;
  }

  async function onPsFile() {
    const f = $("psFile").files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { $("psStatus").textContent = "The PDF is bigger than 5 MB. Select a smaller file."; $("psFile").value = ""; return; }
    ps.file = f;
    $("psStatus").textContent = "Reading the PDF…";
    try {
      const r = await P.parse(await f.arrayBuffer());
      ps.lines = r.earnings.map((l) => Object.assign({ section: "earning" }, l))
        .concat(r.deductions.map((l) => Object.assign({ section: "deduction" }, l)));
      ps.slipNet = r.net;
      if (r.period) { $("psPeriod").value = r.period; $("psDate").value = paydayFor(r.period); }
      renderLines();
      let msg = `Read ${r.earnings.length} earning and ${r.deductions.length} deduction lines` +
        (r.period ? ` for ${periodName(r.period)}` : "") + ". Check them, then click Save.";
      const dup = active("incomes").find((x) => x.kind === "salary" && x.period === r.period && x.id !== ps.id);
      if (dup) msg += " Note: you already have a payslip for this month.";
      $("psStatus").textContent = msg;
    } catch (e) {
      console.error(e);
      $("psStatus").textContent = (e.message || "Cannot read this PDF.") + " The PDF stays attached.";
    }
  }

  const readDataUrl = (file) => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(file);
  });

  async function savePayslip(ev) {
    ev.preventDefault();
    const lines = ps.lines.filter((l) => l.name.trim() || Number(l.amount));
    if (lines.some((l) => !l.name.trim() || !isFinite(Number(l.amount)))) { toast("Each line needs a name and an amount."); return; }
    const period = $("psPeriod").value, date = $("psDate").value;
    if (!period || !date) return;
    ps.lines = lines;
    const t = psTotals();
    const id = ps.id || uuid();
    let file_path = ps.filePath || null;
    if (ps.file) {
      file_path = `${user.id}/${id}.pdf`;
      state.files[file_path] = await readDataUrl(ps.file);
    }
    const base = ps.id ? state.incomes[ps.id] : { id, created_at: nowIso() };
    putLocal("incomes", Object.assign({}, base, {
      kind: "salary", period, received_on: date, type: null,
      amount: t.n, gross: t.g, total_deduction: t.d,
      lines: lines.map((l) => ({ section: l.section, name: l.name.trim(), qty: l.qty || "", amount: Number(l.amount) })),
      note: $("psNote").value.trim() || null, file_path, deleted: false,
    }));
    $("payslipDialog").close();
    toast(ps.id ? "Payslip updated" : "Payslip added");
  }

  async function deletePayslip() {
    const r = ps && ps.id ? state.incomes[ps.id] : null;
    if (!r || !confirm("Delete this payslip and its PDF?")) return;
    putLocal("incomes", Object.assign({}, r, { deleted: true }));
    if (r.file_path) {
      delete state.files[r.file_path];
      save();
      if (navigator.onLine) client.storage.from("payslips").remove([r.file_path]).catch(console.error);
    }
    $("payslipDialog").close();
    toast("Payslip deleted");
  }

  async function openPdf() {
    const path = ps && ps.filePath;
    if (!path) return;
    const w = window.open("", "_blank");
    try {
      let url;
      if (state.files[path]) url = URL.createObjectURL(await (await fetch(state.files[path])).blob());
      else {
        const { data, error } = await client.storage.from("payslips").createSignedUrl(path, 300);
        if (error) throw error;
        url = data.signedUrl;
      }
      if (w) w.location.href = url; else location.href = url;
    } catch (e) {
      if (w) w.close();
      toast("Cannot open the PDF: " + (e.message || e));
    }
  }

  function openOther(id) {
    const r = id ? state.incomes[id] : null;
    editingInc = r ? r.id : null;
    $("oiTitle").textContent = r ? "Edit other income" : "Add other income";
    $("oiDelete").hidden = !r;
    const types = categoryNames("income");
    if (r && !types.includes(r.type)) types.push(r.type);
    $("oiType").innerHTML = types.map((n) => `<option>${esc(n)}</option>`).join("");
    $("oiAmount").value = r ? Number(r.amount).toFixed(2) : "";
    $("oiDate").value = r ? r.received_on : C.today();
    $("oiType").value = r ? r.type : (localStorage.getItem("bajet:lastIncType") || types[0]);
    if (!$("oiType").value) $("oiType").value = types[0];
    $("oiNote").value = r ? (r.note || "") : "";
    $("otherDialog").showModal();
    if (!r) setTimeout(() => $("oiAmount").focus(), 50);
  }

  function saveOther(ev) {
    ev.preventDefault();
    const amount = toAmt($("oiAmount").value);
    if (!(amount > 0)) { $("oiAmount").setCustomValidity("Enter an amount like 150.00"); $("oiAmount").reportValidity(); return; }
    const base = editingInc ? state.incomes[editingInc] : { id: uuid(), created_at: nowIso() };
    const row = Object.assign({}, base, {
      kind: "other", received_on: $("oiDate").value, type: $("oiType").value, amount,
      period: null, gross: null, total_deduction: null, lines: [], file_path: null,
      note: $("oiNote").value.trim() || null, deleted: false,
    });
    localStorage.setItem("bajet:lastIncType", row.type);
    putLocal("incomes", row);
    $("otherDialog").close();
    toast(editingInc ? "Income updated" : "Income added");
  }

  function bindIncome() {
    $("addPayslipBtn").addEventListener("click", () => openPayslip(null));
    $("addOtherBtn").addEventListener("click", () => openOther(null));
    $("psFile").addEventListener("change", onPsFile);
    $("psPeriod").addEventListener("change", () => { if ($("psPeriod").value) $("psDate").value = paydayFor($("psPeriod").value); });
    $("payslipForm").addEventListener("submit", savePayslip);
    $("psCancel").addEventListener("click", () => $("payslipDialog").close());
    $("psDelete").addEventListener("click", deletePayslip);
    $("psOpenPdf").addEventListener("click", openPdf);
    $("payslipForm").addEventListener("input", (ev) => {
      const row = ev.target.closest(".line");
      if (!row) return;
      const l = ps.lines[Number(row.dataset.i)];
      if (ev.target.classList.contains("nm")) l.name = ev.target.value;
      else if (ev.target.classList.contains("amt-in")) { const a = toAmt(ev.target.value); l.amount = isNaN(a) ? ev.target.value : a; }
      updateTotals();
    });
    $("payslipForm").addEventListener("click", (ev) => {
      const del = ev.target.closest("[data-delline]");
      if (del) { ps.lines.splice(Number(del.dataset.delline), 1); renderLines(); }
      const add = ev.target.closest("[data-addline]");
      if (add) {
        ps.lines.push({ section: add.dataset.addline, name: "", qty: "", amount: 0 });
        renderLines();
        const boxes = $(add.dataset.addline === "earning" ? "psEarnings" : "psDeductions").querySelectorAll(".nm");
        if (boxes.length) boxes[boxes.length - 1].focus();
      }
    });
    $("otherForm").addEventListener("submit", saveOther);
    $("oiAmount").addEventListener("input", () => $("oiAmount").setCustomValidity(""));
    $("oiCancel").addEventListener("click", () => $("otherDialog").close());
    $("oiDelete").addEventListener("click", () => {
      if (!editingInc || !confirm("Delete this income?")) return;
      putLocal("incomes", Object.assign({}, state.incomes[editingInc], { deleted: true }));
      $("otherDialog").close();
      toast("Income deleted");
    });
    for (const b of document.querySelectorAll("[data-ishift]")) b.addEventListener("click", () => {
      incPeriod = C.shiftCycle(incPeriod, Number(b.dataset.ishift), holidaySet());
      renderIncome();
    });
    for (const b of document.querySelectorAll("[data-yshift]")) b.addEventListener("click", () => {
      yearShown += Number(b.dataset.yshift);
      renderYear();
    });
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
