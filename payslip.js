// Payslip PDF reader. Reads the text layer of page 1 with pdf.js and finds the
// period, the earning and deduction lines, gross, total deduction and net pay.
// It reads amounts only: ID, bank and tax numbers are not kept.
(function () {
  const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js";
  const WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const MONEY = /-?\d{1,3}(?:,\d{3})*\.\d{2}|-?\d+\.\d{2}/g;
  let loading = null;

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    loading = loading || new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = PDFJS;
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER; resolve(window.pdfjsLib); };
      s.onerror = () => { loading = null; reject(new Error("Cannot load the PDF reader. Check the internet connection.")); };
      document.head.appendChild(s);
    });
    return loading;
  }

  const num = (s) => Number(String(s).replace(/,/g, ""));

  async function readItems(buf) {
    const lib = await loadPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(buf) }).promise;
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    return tc.items
      .filter((i) => i.str && i.str.trim())
      .map((i) => ({ s: i.str.replace(/\s+/g, " ").trim(), x: i.transform[4], y: vp.height - i.transform[5] }));
  }

  // Group text items into visual rows (same baseline, +/- 3 pt).
  function toRows(items) {
    const sorted = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const rows = [];
    for (const it of sorted) {
      const r = rows.find((row) => Math.abs(row.y - it.y) < 3);
      if (r) r.items.push(it); else rows.push({ y: it.y, items: [it] });
    }
    for (const r of rows) r.items.sort((a, b) => a.x - b.x);
    return rows;
  }

  const textOf = (items) => items.map((i) => i.s).join(" ").replace(/\s+/g, " ").trim();
  const lastMoney = (text) => { const m = text.match(MONEY); return m ? num(m[m.length - 1]) : null; };

  // "Normal Overtime 11.00 X 28.20 310.17" -> {name, qty, amount}
  function parseLine(items) {
    const text = textOf(items);
    if (!text) return null;
    let m = text.match(/^(.*?[A-Za-z].*?)\s+(\d+(?:\.\d+)?(?:\s*[xX]\s*\d+(?:\.\d+)?)?)\s+(-?[\d,]+\.\d{2})$/);
    if (m) return { name: m[1].trim(), qty: m[2].replace(/\s+/g, " "), amount: num(m[3]) };
    m = text.match(/^(.*?[A-Za-z].*?)\s+(-?[\d,]+\.\d{2})$/);
    if (m) return { name: m[1].trim(), qty: "", amount: num(m[2]) };
    return null;
  }

  async function parse(buf) {
    const items = await readItems(buf);
    const rows = toRows(items);
    const full = rows.map((r) => textOf(r.items)).join("\n");

    let period = null;
    const pm = full.match(/Period\s*:?\s*([A-Za-z]+)\s*[\/\-\s]\s*(\d{4})/i);
    if (pm) {
      const mi = MONTHS.findIndex((m) => m.startsWith(pm[1].toLowerCase().slice(0, 3)));
      if (mi >= 0) period = `${pm[2]}-${String(mi + 1).padStart(2, "0")}`;
    }

    const earnHead = items.find((i) => /^earnings?\b/i.test(i.s));
    const dedHead = items.find((i) => /^deductions?\b/i.test(i.s));
    const grossRow = rows.find((r) => /gross\s+earning/i.test(textOf(r.items)));
    if (!earnHead || !dedHead || !grossRow) {
      throw new Error("The app does not know this PDF layout. Enter the lines by hand.");
    }
    const split = dedHead.x - 3;
    const earnings = [];
    const deductions = [];
    for (const r of rows) {
      if (r.y <= earnHead.y + 2 || r.y >= grossRow.y - 2) continue;
      const a = parseLine(r.items.filter((i) => i.x < split));
      const b = parseLine(r.items.filter((i) => i.x >= split));
      if (a) earnings.push(a);
      if (b) deductions.push(b);
    }
    const gross = lastMoney(textOf(grossRow.items.filter((i) => i.x < split)));
    const totalDeduction = lastMoney(textOf(grossRow.items.filter((i) => i.x >= split)));
    const netRow = rows.find((r) => /net+\s*pay/i.test(textOf(r.items)));
    const net = netRow ? lastMoney(textOf(netRow.items)) : null;

    if (!earnings.length) throw new Error("No earning lines found in this PDF. Enter the lines by hand.");
    return { period, earnings, deductions, gross, totalDeduction, net };
  }

  // Group a payslip line name for the year summary.
  function classify(name) {
    const n = String(name).toLowerCase();
    if (/\b(asb|asn|pnb|amanah saham)\b/.test(n)) return "asb";
    if (/\b(epf|kwsp)\b/.test(n)) return "epf";
    if (/\b(socso|perkeso|skbbk|sksps)\b/.test(n)) return "socso";
    if (/\b(eis|sip)\b|employment insurance/.test(n)) return "eis";
    if (/\b(pcb|mtd)\b|income tax|\btax\b|cukai/.test(n)) return "pcb";
    if (/zakat/.test(n)) return "zakat";
    return null;
  }

  window.BajetPayslip = { parse, classify, loadPdfJs };
})();
