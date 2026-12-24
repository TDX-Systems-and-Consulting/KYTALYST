const { test } = require('node:test'); const assert = require('node:assert/strict'); const L = require('../hipshot-leads.js');
const rows = [
  { kind: 'founding', email: 'Sam@x.com', name: 'Sam', zip: '63301', hipshot: 80000, createdAt: 3 },
  { kind: 'bid', email: 'sam@x.com', name: 'Samuel', zip: '63301', phone: '314', propertyStatus: 'own', hipshot: 70000, createdAt: 2 },
  { kind: 'hipshot', email: 'jo@x.com', name: '=HYPERLINK("evil")', zip: '10001', emailOk: true, createdAt: 1 }];
test('one row per person, newest details win, requests add up', () => {
  const p = L.group(rows); assert.equal(p.length, 2);
  assert.deepEqual([p[0].name, p[0].hipshot, p[0].phone, p[0].bid, p[0].founding, p[0].emailOk], ['Sam', 80000, '314', true, true, false]);
});
test('spreadsheet cells from the public cannot run as formulas', () => { const c = L.csv(L.group(rows)); assert.match(c, /"'=HYPERLINK\(""evil""\)"/); assert.match(c, /"Owns it"/); });
