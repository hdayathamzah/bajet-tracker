// Salary-cycle date logic. All dates are "YYYY-MM-DD" strings in local time.
(function () {
  const PAY_DAY = 28;

  function toStr(d) {
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
  }
  function fromStr(s) {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(s, n) {
    const d = fromStr(s);
    d.setDate(d.getDate() + n);
    return toStr(d);
  }
  function daysBetween(a, b) {
    // whole days from a to b (b - a)
    return Math.round((fromStr(b) - fromStr(a)) / 86400000);
  }
  function today() { return toStr(new Date()); }

  // Actual salary day for a month (month0 = 0..11). holidaySet: Set of "YYYY-MM-DD".
  function payday(year, month0, holidaySet) {
    const d = new Date(year, month0, PAY_DAY);
    for (let i = 0; i < 15; i++) {
      const dow = d.getDay();
      if (dow !== 0 && dow !== 6 && !holidaySet.has(toStr(d))) break;
      d.setDate(d.getDate() - 1);
    }
    return toStr(d);
  }

  // Cycle that starts with the salary of (year, month0).
  function cycleOf(year, month0, holidaySet) {
    const start = payday(year, month0, holidaySet);
    const nx = new Date(year, month0 + 1, 1);
    const nextPay = payday(nx.getFullYear(), nx.getMonth(), holidaySet);
    return {
      year, month0, start, end: addDays(nextPay, -1), nextPay,
      name: new Date(year, month0, 1).toLocaleString("en-GB", { month: "long", year: "numeric" }) + " cycle",
    };
  }

  // Cycle that contains a date.
  function cycleFor(dateStr, holidaySet) {
    const d = fromStr(dateStr);
    let y = d.getFullYear(), m = d.getMonth();
    if (dateStr < payday(y, m, holidaySet)) {
      const p = new Date(y, m - 1, 1);
      y = p.getFullYear(); m = p.getMonth();
    }
    return cycleOf(y, m, holidaySet);
  }

  function shiftCycle(c, n, holidaySet) {
    const d = new Date(c.year, c.month0 + n, 1);
    return cycleOf(d.getFullYear(), d.getMonth(), holidaySet);
  }

  function monthOf(year, month0) {
    const start = toStr(new Date(year, month0, 1));
    const end = toStr(new Date(year, month0 + 1, 0));
    return {
      year, month0, start, end,
      name: new Date(year, month0, 1).toLocaleString("en-GB", { month: "long", year: "numeric" }),
    };
  }
  function shiftMonth(c, n) {
    const d = new Date(c.year, c.month0 + n, 1);
    return monthOf(d.getFullYear(), d.getMonth());
  }

  window.BajetCycle = { toStr, fromStr, addDays, daysBetween, today, payday, cycleOf, cycleFor, shiftCycle, monthOf, shiftMonth };
})();
