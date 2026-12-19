const {test}=require('node:test');
const assert=require('node:assert/strict');
const B=require('../hipshot-builder.js');
const house={sqft:1400,baths:1,stories:1,year:1955};
test('nothing selected gives a zero range',()=>{
  const e=B.estimate({house,levels:{},qty:{}});
  assert.equal(e.lines.length,0); assert.equal(e.low,0); assert.equal(e.high,0);
});
test('mid kitchen, bath, flooring, paint, HVAC and roof on 1,400 sq ft',()=>{
  const e=B.estimate({house,levels:{kit:'M',bath:'M',floor:'M',paint:'M',hvac:'M',roof:'M'},contingency:0.15});
  assert.deepEqual(e.work,{low:45645,high:78365});
  // soft costs 5% / 8%, then 15% contingency, rounded to $500
  assert.equal(e.low,55000); assert.equal(e.high,97500); assert.equal(e.hipshot,76500);
});
test('quantities, per-square-foot full rewire and flat light roof',()=>{
  const it=id=>B.ITEMS.find(i=>i.id===id);
  const h={sqft:2000,baths:2.5,stories:2};
  assert.equal(B.quantity(it('bath'),h,{}),3);
  assert.equal(B.quantity(it('win'),h,{win:'4'}),4);
  assert.deepEqual(B.lineCost(it('elec'),'F',{sqft:2000,stories:1},{}),{low:18000,high:32000,qty:1});
  assert.deepEqual(B.lineCost(it('roof'),'L',{sqft:2000,stories:2},{}),{low:500,high:2500,qty:1});
  assert.deepEqual(B.lineCost(it('roof'),'M',{sqft:2000,stories:2},{}),{low:6500,high:9750,qty:1});
});
test('bad inputs fall back to safe defaults',()=>{
  const e=B.estimate({house:{sqft:'abc',baths:-1},levels:{dry:'L',xyz:'M',paint:'Q'},contingency:9});
  assert.equal(e.house.sqft,1400); assert.equal(e.contingency,0.15); assert.equal(e.lines.length,1);
  assert.equal(e.soft.low,1500); assert.equal(e.soft.high,2500);
});
test('every item has low <= high at every level',()=>{
  for(const it of B.ITEMS) for(const l of ['L','M','F']) assert.ok(it[l][0]<=it[l][1],it.id+l);
});
