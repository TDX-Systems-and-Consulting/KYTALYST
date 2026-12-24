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
  assert.equal(e.soft.low,500); assert.equal(e.soft.high,1000);
});
test('every item has low <= high at every level',()=>{
  for(const it of B.ITEMS) for(const l of ['L','M','F']) assert.ok(it[l][0]<=it[l][1],it.id+l);
});
const LIVE={version:2,area:'St. Louis',updated:'2026-12-24',prices:{kit:{low:17000,high:23000},bath:{low:6250,high:8000},floor:{low:7.25,high:8.75}}};
test('live JTXD ranges replace kitchen, bath and flooring only',()=>{
  const done=B.applyLivePrices(LIVE);
  try{
    assert.deepEqual(done.sort(),['bath','floor','kit']);
    const it=id=>B.ITEMS.find(i=>i.id===id);
    assert.deepEqual(it('kit').M.slice(0,2),[17000,23000]);
    assert.deepEqual(it('bath').M.slice(0,2),[6250,8000]);
    // Light and Full keep the market numbers, and only Mid is labeled JTXD.
    assert.deepEqual(it('kit').L.slice(0,2),[4000,8000]); assert.deepEqual(it('kit').F.slice(0,2),[30000,55000]);
    const src=l=>B.estimate({house,levels:l}).lines.map(x=>x.source);
    assert.deepEqual(src({kit:'M'}),['jobsmetrix']); assert.deepEqual(src({kit:'L'}),['market']);
    assert.deepEqual(src({bath:'F',paint:'M'}),['market','market']);
    assert.equal(it('paint').source,'market');
    assert.match(B.estimate({house,levels:{kit:'M'}}).priceVersion,/^JTXD pricing \(2026-12-24\)/);
  } finally { B.resetPrices(); }
  assert.deepEqual(B.ITEMS.find(i=>i.id==='kit').M.slice(0,2),[15000,28000]);
  assert.match(B.PRICE_VERSION,/^Draft/);
});
test('partial, old or broken price data never breaks the page',()=>{
  assert.deepEqual(B.applyLivePrices({version:2,prices:{bath:{low:5000,high:4000},kit:{low:'x',high:1},floor:{low:7,high:9}}}),['floor']);
  assert.deepEqual(B.applyLivePrices({version:1,packages:{kitchen:{n:4,median:1}}}),[]);
  B.resetPrices();
});
test('loadLivePrices falls back to draft prices on any failure',async()=>{
  assert.deepEqual(await B.loadLivePrices(async()=>{throw new Error('offline');}),[]);
  assert.deepEqual(await B.loadLivePrices(async()=>({ok:false})),[]);
  assert.deepEqual(await B.loadLivePrices(async()=>({ok:true,json:async()=>({error:'x'})})),[]);
  assert.equal(B.ITEMS.find(i=>i.id==='kit').source,'market');
  const ok=await B.loadLivePrices(async(url)=>{assert.equal(url,B.LIVE_URL);return {ok:true,json:async()=>LIVE};});
  assert.equal(ok.length,3); B.resetPrices();
});

test('flooring can cover part of the house, and small jobs carry small fees',()=>{
  const f=B.ITEMS.find(i=>i.id==='floor');
  assert.equal(B.quantity(f,{sqft:2000},{}),1700);
  assert.deepEqual(B.lineCost(f,'M',{sqft:2000,stories:1},{floor:600}),{low:3300,high:5100,qty:600});
  assert.deepEqual(B.lineCost(f,'M',{sqft:2000,stories:1},{floor:0}),{low:0,high:0,qty:0});
  const small=B.estimate({house:{sqft:1540,stories:1},levels:{roof:'M'},contingency:0.1});
  assert.ok(small.soft.low<=1000&&small.soft.high<=1500);
});
