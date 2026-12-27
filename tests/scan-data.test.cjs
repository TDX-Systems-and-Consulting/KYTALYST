// Owner, sale history, listing-agent and starting-price rules in the scanner.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ownerAndSales, listingInfo, startingPrice, cleanPhone, compsForScan, subjectFacts } = require('../functions/index.js')._test;

const record = {
  lastSaleDate: '2026-07-18T00:00:00.000Z', lastSalePrice: 295000, ownerOccupied: true,
  owner: { names: ['Ron Example', 'Jane Example'], type: 'Individual', mailingAddress: { formattedAddress: '2617 Spendthrift Ct, Owensboro, KY 42303' } },
  history: {
    '2019-05-02': { event: 'Sale', date: '2019-05-02T00:00:00.000Z', price: 212000 },
    '2026-07-18': { event: 'Sale', date: '2026-07-18T00:00:00.000Z', price: 295000 },
    '2012-01-10': { event: 'Sale', date: '2012-01-10T00:00:00.000Z', price: 0 }
  }
};

test('owner and recorded sales come out newest first, zero-dollar transfers dropped', () => {
  const r = ownerAndSales(record);
  assert.deepEqual(r.owner, { names: ['Ron Example', 'Jane Example'], type: 'Individual', mailingAddress: '2617 Spendthrift Ct, Owensboro, KY 42303', occupied: true });
  assert.deepEqual(r.lastSale, { date: '2026-07-18', price: 295000 });
  assert.deepEqual(r.saleHistory, [{ date: '2026-07-18', price: 295000 }, { date: '2019-05-02', price: 212000 }]);
  assert.deepEqual(ownerAndSales(null), { owner: null, lastSale: null, saleHistory: [] });
});

test('starting price: active listing → asking price; inactive + later sale → sale price; inactive, no newer sale → old asking', () => {
  const sale = { date: '2026-07-18', price: 295000 };
  assert.deepEqual(startingPrice({ status: 'Active', price: 299900 }, sale), { price: 299900, source: 'listing' });
  assert.deepEqual(startingPrice({ status: 'Inactive', price: 299900, listedDate: '2026-05-01T00:00:00Z' }, sale), { price: 295000, source: 'lastSale' });
  assert.deepEqual(startingPrice({ status: 'Inactive', price: 299900, listedDate: '2026-09-01T00:00:00Z' }, sale), { price: 299900, source: 'inactiveListing' });
  assert.deepEqual(startingPrice({ status: 'Inactive', price: 299900, listedDate: '2026-05-01T00:00:00Z' }, null), { price: 299900, source: 'inactiveListing' });
});

test('listing agent, office and MLS details are passed through with clean phone numbers', () => {
  const info = listingInfo({ status: 'Active', price: 189000, mlsName: 'Owensboro MLS', mlsNumber: '123456', listedDate: '2026-11-01T00:00:00Z', daysOnMarket: 28,
    listingAgent: { name: 'Pat Agent', phone: '+1 (270) 555-0101', email: 'pat@example.com' }, listingOffice: { name: 'Example Realty', phone: '270.555.0199' } });
  assert.equal(info.agentName, 'Pat Agent'); assert.equal(info.agentPhone, '2705550101'); assert.equal(info.officePhone, '2705550199');
  assert.equal(info.mlsNumber, '123456'); assert.equal(info.listedDate, '2026-11-01'); assert.equal(info.daysOnMarket, 28);
  assert.equal(listingInfo(null), null);
  assert.equal(cleanPhone(''), null);
});

test('comps keep distance, age and status, and never claim a sold date', () => {
  const [c] = compsForScan([{ formattedAddress: '2 Comp St', price: 200000, squareFootage: 1400, distance: 6.2, daysOld: 400, correlation: 0.9, status: 'Inactive', propertyType: 'Single Family', listedDate: '2026-01-02T00:00:00Z' }, { price: 0 }]);
  assert.equal(c.distance, 6.2); assert.equal(c.daysOld, 400); assert.equal(c.status, 'Inactive'); assert.equal(c.listedDate, '2026-01-02');
  assert.equal('soldDate' in c, false);
  assert.deepEqual(compsForScan(undefined), []);
});
test('an off-market house uses its real size; an unknown size stays unknown', () => {
  assert.equal(subjectFacts(null, { subjectProperty: { squareFootage: 2400, bedrooms: 4 } }, null).sqft, 2400);
  assert.equal(subjectFacts(null, {}, { squareFootage: 980, yearBuilt: 1951 }).sqft, 980);
  assert.equal(subjectFacts(null, {}, null).sqft, null);
});
