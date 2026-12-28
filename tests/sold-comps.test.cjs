const { test } = require('node:test');
const assert = require('node:assert/strict');
const Sold = require('../sold-comps.js');
const Model = require('../deal-model.js');

const NOW = new Date('2026-12-27T12:00:00Z');
const cash = { financing: 'cash', monthlyHolding: 0 };
const subject = { address: '3904 Walsh Street, St. Louis, MO 63116', sqft: 1100, beds: 3, baths: 1 };

function comp(address, soldPrice, sqft, soldDate, extra) {
  return Object.assign({ address, soldPrice, sqft, soldDate, source: 'Agent / MLS', include: true }, extra || {});
}

const three = [
  comp('433 Winston Dr, St Louis, MO 63125', 230000, 962, '2026-12-23'),
  comp('700 Chevron Dr, St Louis, MO 63125', 225000, 1148, '2026-12-23', { source: 'Zillow / Redfin' }),
  comp('614 Weiss Ave, St Louis, MO 63125', 243000, 1312, '2026-12-11')
];

test('size adjustment is sold price per sq ft times subject sq ft, and never invents a size', () => {
  assert.equal(Sold.adjustComp(230000, 962, 1100), Math.round(230000 / 962 * 1100));
  assert.equal(Sold.adjustComp(230000, 962, 0), null);
  assert.equal(Sold.adjustComp(230000, 0, 1100), null);
  const missing = Sold.analyze({ address: subject.address }, three, NOW);
  assert.equal(missing.arv, null);
  assert.equal(missing.holdVerdict, true);
  assert.match(missing.strengthReasons.join(' '), /never assumes a size/);
});

test('three valid sold comps produce ARV low / mid / high from adjusted values', () => {
  const a = Sold.analyze(subject, three, NOW);
  const adjusted = three.map(c => Sold.adjustComp(c.soldPrice, c.sqft, subject.sqft)).sort((x, y) => x - y);
  assert.equal(a.validCount, 3);
  assert.equal(a.arv.low, adjusted[0]);
  assert.equal(a.arv.mid, adjusted[1]);
  assert.equal(a.arv.high, adjusted[2]);
  assert.equal(a.arv.median, adjusted[1]);
  assert.equal(a.rows[0].source, 'Agent / MLS');
  assert.equal(a.rows[0].soldDate, '2026-12-23');
  assert.match(a.method, /sold price ÷ comp sq ft × subject sq ft/);
});

test('excluding an outlier comp updates ARV and can restore a held verdict', () => {
  const withOutlier = three.concat([comp('1 Outlier St, St Louis, MO', 90000, 1100, '2026-12-20', { source: 'Other' })]);
  const wide = Sold.analyze(subject, withOutlier, NOW);
  assert.equal(wide.validCount, 4);
  assert.equal(wide.holdVerdict, true);
  assert.equal(wide.strength, 'wide');
  withOutlier[3].include = false;
  const cleaned = Sold.analyze(subject, withOutlier, NOW);
  assert.equal(cleaned.validCount, 3);
  assert.equal(cleaned.arv.mid, Sold.analyze(subject, three, NOW).arv.mid);
});

test('fewer than 3 included comps, missing sq ft, or stale sales hold the firm verdict', () => {
  const two = Sold.evaluateDeal({ ...subject, listingStatus: 'listed', askingPrice: 90000, rehabLow: 75000, rehabHigh: 90000, comps: three.slice(0, 2), assumptions: cash }, NOW);
  assert.equal(two.analysis.holdVerdict, true);
  assert.equal(two.verdict.label, 'NOT ENOUGH COMPS YET');
  assert.equal(two.verdict.isDeal, false);

  const noSize = three.map(c => ({ ...c, sqft: '' }));
  const missing = Sold.evaluateDeal({ ...subject, listingStatus: 'listed', askingPrice: 90000, rehabLow: 75000, rehabHigh: 90000, comps: noSize, assumptions: cash }, NOW);
  assert.equal(missing.analysis.validCount, 0);
  assert.equal(missing.verdict.isDeal, false);
  assert.match(missing.verdict.label, /NOT ENOUGH COMPS YET|TOO CLOSE TO CALL/);

  const stale = three.map(c => ({ ...c, soldDate: '2026-01-01' }));
  const old = Sold.analyze(subject, stale, NOW);
  assert.equal(old.strength, 'stale');
  assert.equal(old.holdVerdict, true);
});

test('listed Deal / No Deal uses conservative low ARV + high Hipshot and existing deal math', () => {
  const tight = [
    comp('A St', 220000, 1100, '2026-12-01'),
    comp('B St', 222000, 1100, '2026-12-05'),
    comp('C St', 221000, 1100, '2026-12-10')
  ];
  const deal = Sold.evaluateDeal({ ...subject, listingStatus: 'listed', askingPrice: 80000, rehabLow: 20000, rehabHigh: 25000, comps: tight, assumptions: cash }, NOW);
  const conservative = Model.evaluate({ purchasePrice: 80000, arv: deal.analysis.arv.low, rehab: 25000, assumptions: cash });
  assert.equal(deal.analysis.strength, 'strong');
  assert.equal(deal.verdict.label, 'DEAL');
  assert.equal(deal.verdict.isDeal, true);
  assert.equal(deal.conservative.projectedProfit, conservative.projectedProfit);
  assert.equal(deal.verdict.mao, conservative.mao);

  const noDeal = Sold.evaluateDeal({ ...subject, listingStatus: 'listed', askingPrice: 210000, rehabLow: 75000, rehabHigh: 90000, comps: tight, assumptions: cash }, NOW);
  assert.equal(noDeal.verdict.label, 'NO DEAL');
  assert.equal(noDeal.verdict.isDeal, false);
});

test('off-market Max Offer works with a blank seller asking price', () => {
  const tight = [
    comp('A St', 220000, 1100, '2026-12-01'),
    comp('B St', 222000, 1100, '2026-12-05'),
    comp('C St', 221000, 1100, '2026-12-10')
  ];
  const off = Sold.evaluateDeal({ ...subject, listingStatus: 'offmarket', askingPrice: '', rehabLow: 75000, rehabHigh: 90000, comps: tight, assumptions: cash }, NOW);
  const expected = Model.evaluate({ purchasePrice: 1, arv: off.analysis.arv.low, rehab: 90000, assumptions: cash });
  assert.equal(off.verdict.label, 'MAX OFFER');
  assert.equal(off.verdict.mao, expected.mao);
  assert.ok(off.verdict.mao > 0);

  const withAsk = Sold.evaluateDeal({ ...subject, listingStatus: 'offmarket', askingPrice: 70000, rehabLow: 20000, rehabHigh: 25000, comps: tight, assumptions: cash }, NOW);
  assert.equal(withAsk.verdict.label, 'DEAL');
});

test('URL params prefill Hipshot range or a single Hipshot without treating Hipshot as a bid', () => {
  const range = Sold.parseHandoff('?address=3904%20Walsh%20Street%2C%20St.%20Louis%2C%20MO%2063116&rehabLow=75000&rehabHigh=90000&sqft=1015');
  assert.equal(range.openComps, true);
  assert.equal(range.address, '3904 Walsh Street, St. Louis, MO 63116');
  assert.equal(range.rehabLow, '75000');
  assert.equal(range.rehabHigh, '90000');
  assert.equal(range.sqft, '1015');
  const rehab = Sold.rehabRange(range);
  assert.deepEqual({ low: rehab.low, high: rehab.high, mid: rehab.mid, kind: rehab.kind }, { low: 75000, high: 90000, mid: 82500, kind: 'range' });
  assert.match(rehab.label, /ballpark estimate — not a bid/);

  const single = Sold.parseHandoff('hipshot=80000&address=1%20Main');
  assert.equal(single.openComps, true);
  assert.equal(Sold.rehabRange(single).low, 72000);
  assert.equal(Sold.rehabRange(single).high, 88000);

  const blob = Sold.parseHandoff('hipshot=' + encodeURIComponent(JSON.stringify({ address: '9 Oak St', rehabLow: 75000, rehabHigh: 90000 })));
  assert.equal(blob.address, '9 Oak St');
  assert.equal(blob.rehabHigh, 90000);

  const scanOnly = Sold.parseHandoff('?address=123%20Test%20St');
  assert.equal(scanOnly.openComps, false);
});

test('a single Hipshot still uses the existing ±10% range', () => {
  const rehab = Sold.rehabRange({ hipshot: 30000 });
  assert.deepEqual({ low: rehab.low, high: rehab.high, mid: rehab.mid }, { low: 27000, high: 33000, mid: 30000 });
});

test('no personal buy-box limits: a big rehab or price is judged on the numbers', () => {
  const comps = [[600000, 2000, '2026-11-01'], [610000, 2020, '2026-10-20'], [595000, 1980, '2026-11-15']].map(([soldPrice, sqft, soldDate], i) => ({ address: i + ' Big St', soldPrice, sqft, soldDate, include: true }));
  const r = Sold.evaluateDeal({ address: '9 Big St', sqft: 2000, listingStatus: 'listed', askingPrice: 250000, rehabLow: 118000, rehabHigh: 135000, comps, assumptions: {} }, new Date('2026-12-28T12:00:00Z'));
  assert.equal(r.verdict.label, 'DEAL');
});
test('repeat, future, own-address and wrong-size comps cannot make a deal', () => {
  const now = new Date('2026-12-28T12:00:00Z');
  const c = (address, o) => Object.assign({ address, soldPrice: 260000, sqft: 1500, soldDate: '2026-11-01', include: true }, o);
  const run = comps => Sold.evaluateDeal({ address: '9 Test St', sqft: 1500, listingStatus: 'listed', askingPrice: 90000, rehabLow: 50000, rehabHigh: 60000, comps, assumptions: {} }, now);
  const good = [c('1 A St'), c('2 B St', { soldPrice: 262000 }), c('3 C St', { soldPrice: 258000 })];
  assert.equal(run(good).verdict.label, 'DEAL');
  assert.equal(run([good[0], c('1 a st.', { soldPrice: 270000 }), good[2]]).verdict.label, 'NOT ENOUGH COMPS YET');
  assert.equal(run([c(''), c(''), c('')]).verdict.isDeal, false);
  assert.equal(run(good.map(x => ({ ...x, soldDate: '2027-06-01' }))).verdict.isDeal, false);
  assert.equal(run([good[0], good[1], c('9 Test St', { soldPrice: 261000 })]).verdict.isDeal, false);
  const big = run([good[0], good[1], c('4 D St', { soldPrice: 400000, sqft: 2300 })]);
  assert.equal(big.verdict.isDeal, false); assert.equal(big.analysis.strength, 'size');
});
