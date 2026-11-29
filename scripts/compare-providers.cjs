#!/usr/bin/env node
/*
 * Compare property data providers on houses where you KNOW the real sale.
 * Run in Google Cloud Shell:
 *   RENTCAST_API_KEY=... REAPI_KEY=... node scripts/compare-providers.cjs
 * (see the setup lines in ACCOUNTS_SETUP.md / the chat — keys are read from the
 *  environment and never printed). Edit TEST_HOUSES below.
 * Cost: RentCast 2 requests per house; RealEstateAPI 1 Property Detail call per house.
 * Full raw responses are saved to ./provider-compare/ for a closer look.
 */
'use strict';
const fs = require('fs');
const path = require('path');

// address, the sale you know (price + date YYYY-MM-DD), and a note
const TEST_HOUSES = [
  { address: '2617 Spendthrift Cv, Owensboro, KY 42303', soldPrice: 295000, soldDate: '2026-06-08', note: "Parents' house (realtor.com: sold Jun 8, 2026)" },
  // { address: '123 Main St, Wentzville, MO 63385', soldPrice: 210000, soldDate: '2026-09-15', note: 'JTXD flip' },
];

const RC_BASE = process.env.RENTCAST_BASE || 'https://api.rentcast.io/v1';
const RE_BASE = process.env.REAPI_BASE || 'https://api.realestateapi.com/v2';
const OUT = path.join(process.cwd(), 'provider-compare');

const day = d => (d ? String(d).slice(0, 10) : '');
const money = n => (n === null || n === undefined || n === '' || isNaN(Number(n)) ? '—' : '$' + Math.round(Number(n)).toLocaleString('en-US'));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);

async function getJson(url, opts) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch (_) { body = text; }
  return { status: res.status, body };
}

async function rentcast(address) {
  const key = process.env.RENTCAST_API_KEY;
  if (!key) return { skipped: 'no RENTCAST_API_KEY' };
  const h = { headers: { 'X-Api-Key': key, Accept: 'application/json' } };
  const a = encodeURIComponent(address);
  const [rec, lst] = await Promise.all([
    getJson(`${RC_BASE}/properties?address=${a}&limit=1`, h),
    getJson(`${RC_BASE}/listings/sale?address=${a}&limit=1`, h)
  ]);
  const r = Array.isArray(rec.body) ? rec.body[0] : null;
  const l = Array.isArray(lst.body) ? lst.body[0] : null;
  return {
    raw: { record: rec, listing: lst },
    lastSaleDate: day(r?.lastSaleDate), lastSalePrice: r?.lastSalePrice ?? null,
    buyer: '(not provided — current owner below)', owner: (r?.owner?.names || []).join(' & '),
    mlsStatus: l?.status || '', mlsSoldPrice: null, mlsSoldDate: '',
    listingAgent: [l?.listingAgent?.name, l?.listingOffice?.name].filter(Boolean).join(' · '),
    buyerAgent: '(not provided)',
    error: rec.status >= 400 ? `records HTTP ${rec.status}` : ''
  };
}

async function realestateapi(address) {
  const key = process.env.REAPI_KEY;
  if (!key) return { skipped: 'no REAPI_KEY' };
  const res = await getJson(`${RE_BASE}/PropertyDetail`, {
    method: 'POST', headers: { 'x-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ address })
  });
  const d = res.body && res.body.data ? res.body.data : {};
  const o = d.ownerInfo || {};
  const ls = d.lastSale || {};
  const mls = Array.isArray(d.mlsHistory) ? d.mlsHistory.slice().sort((x, y) => String(y.statusDate || '').localeCompare(String(x.statusDate || ''))) : [];
  const latest = mls[0] || {};
  const names = v => (Array.isArray(v) ? v.join(' & ') : v || '');
  return {
    raw: res,
    lastSaleDate: day(ls.saleDate || d.lastSaleDate), lastSalePrice: ls.saleAmount ?? d.lastSalePrice ?? null,
    buyer: names(ls.buyerNames), owner: [o.owner1FullName, o.owner2FullName, o.companyName].filter(Boolean).join(' & '),
    mlsStatus: d.mlsSold ? 'Sold' : d.mlsPending ? 'Pending' : d.mlsActive ? 'Active' : (latest.status || ''),
    mlsSoldPrice: d.mlsSoldPrice ?? null, mlsSoldDate: day(d.mlsLastSaleDate),
    listingAgent: [latest.agentName, latest.agentOffice].filter(Boolean).join(' · '),
    buyerAgent: '(see raw mlsHistory)',
    error: res.status >= 400 ? `HTTP ${res.status}: ${typeof res.body === 'string' ? res.body.slice(0, 120) : (res.body.message || res.body.error || '')}` : ''
  };
}

function verdict(r, house) {
  if (r.skipped) return 'skipped';
  const prices = [r.lastSalePrice, r.mlsSoldPrice].map(Number).filter(n => n > 0);
  const dates = [r.lastSaleDate, r.mlsSoldDate].filter(Boolean);
  const priceOk = prices.some(p => Math.abs(p - house.soldPrice) <= 1000);
  const dateOk = dates.some(d => Math.abs(new Date(d) - new Date(house.soldDate)) <= 45 * 864e5);
  return priceOk && dateOk ? 'MATCH ✓' : priceOk ? 'price ✓, date ✗' : dateOk ? 'date ✓, price ✗' : 'MISSED ✗';
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const score = { RentCast: 0, RealEstateAPI: 0 };
  for (const house of TEST_HOUSES) {
    console.log(`\n=== ${house.address}\n    Known: ${money(house.soldPrice)} on ${house.soldDate}  (${house.note || ''})`);
    const results = { RentCast: await rentcast(house.address).catch(e => ({ error: e.message })),
                      RealEstateAPI: await realestateapi(house.address).catch(e => ({ error: e.message })) };
    for (const [name, r] of Object.entries(results)) {
      if (r.raw) fs.writeFileSync(path.join(OUT, `${slug(house.address)}.${name}.json`), JSON.stringify(r.raw, null, 2));
      const v = verdict(r, house);
      if (v === 'MATCH ✓') score[name]++;
      console.log(`  ${name.padEnd(14)} ${v}${r.skipped ? ' (' + r.skipped + ')' : ''}${r.error ? '  [' + r.error + ']' : ''}`);
      if (r.skipped) continue;
      console.log(`    Recorded sale: ${money(r.lastSalePrice)} ${r.lastSaleDate || '(none)'} · buyer: ${r.buyer || '—'}`);
      console.log(`    Owner now:     ${r.owner || '—'}`);
      console.log(`    MLS:           ${r.mlsStatus || '—'} · sold ${money(r.mlsSoldPrice)} ${r.mlsSoldDate || ''}`);
      console.log(`    Listing agent: ${r.listingAgent || '—'}`);
    }
  }
  console.log(`\nScore (exact matches of ${TEST_HOUSES.length}): ` + Object.entries(score).map(([k, v]) => `${k} ${v}`).join(' · '));
  console.log(`Raw responses saved in ${OUT}/`);
})();
