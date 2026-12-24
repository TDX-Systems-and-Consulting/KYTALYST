// Turns raw Hipshot sign-ups into one row per person, and a spreadsheet.
(function (root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; else root.HipshotLeads = api; })(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const STATUS = { looking: 'Just looking', contract: 'Under contract', own: 'Owns it' };
  // rows come newest first; the newest value of each field wins.
  function group(rows) {
    const by = new Map();
    for (const r of rows) {
      const key = String(r.email || '').trim().toLowerCase() || r.visitor;
      const p = by.get(key) || { bid: false, founding: false, emailOk: !!r.emailOk, at: r.createdAt, first: r.createdAt, count: 0 };
      for (const k of ['name', 'email', 'zip', 'phone', 'propertyStatus', 'address', 'low', 'high', 'hipshot', 'summary']) if (p[k] == null && r[k] != null) p[k] = r[k];
      if (r.kind === 'bid') p.bid = true; if (r.kind === 'founding') p.founding = true;
      p.first = r.createdAt; p.count++; by.set(key, p);
    }
    return [...by.values()];
  }
  // A cell starting with = + - @ could run as a formula in Excel, and these come from the public.
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  function csv(people) {
    const head = ['Name', 'Email', 'Phone', 'ZIP', 'Wants bid', 'Deal status', 'Wants KYTALYST', 'OK to email news', 'Address', 'Low', 'High', 'Hipshot', 'Last seen'];
    return [head, ...people.map(p => [p.name, p.email, p.phone, p.zip, p.bid ? 'Yes' : '', STATUS[p.propertyStatus], p.founding ? 'Yes' : '', p.emailOk ? 'Yes' : 'No', p.address, p.low, p.high, p.hipshot, p.at ? new Date(p.at).toISOString().slice(0, 10) : ''])].map(r => r.map(cell).join(',')).join('\r\n');
  }
  return { STATUS, group, csv };
});
