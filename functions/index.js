const { http } = require('@google-cloud/functions-framework');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

// --- Access control -------------------------------------------------------
// Every scan costs RentCast + Anthropic credits, so only signed-in KYTALYST
// users from approved web addresses may run one, with a daily cap per user.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://kytalyst.com,https://www.kytalyst.com,https://tdx-kytalyst.com,https://www.tdx-kytalyst.com')
  .split(',').map(s => s.trim()).filter(Boolean);
const SCAN_DAILY_LIMIT = Number(process.env.SCAN_DAILY_LIMIT || 50);
// Invite-only: only these sign-in emails may scan. '*' opens it to every signed-in account.
const OWNER_EMAILS = (process.env.OWNER_EMAILS || 'travis@7pillarsgroup.org')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const REQUIRE_AUTH = process.env.REQUIRE_AUTH !== 'false';

function firebase() {
  if (!getApps().length) initializeApp();
  return { auth: getAuth(), db: getFirestore() };
}
function originAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  return process.env.ALLOW_LOCALHOST === 'true' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}
function centralDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
async function authorize(req) {
  if (!REQUIRE_AUTH) return { uid: 'anonymous' };
  const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!match) throw Object.assign(new Error('Sign in to scan properties'), { status: 401 });
  let decoded;
  try {
    decoded = await firebase().auth.verifyIdToken(match[1]);
  } catch (_) {
    throw Object.assign(new Error('Your sign-in expired. Sign in again.'), { status: 401 });
  }
  const email = String(decoded.email || '').toLowerCase();
  if (!OWNER_EMAILS.includes('*') && !OWNER_EMAILS.includes(email)) {
    throw Object.assign(new Error('KYTALYST is invite-only right now.'), { status: 403 });
  }
  return { uid: decoded.uid, email };
}
async function countScan(user) {
  if (!REQUIRE_AUTH) return;
  const { db } = firebase();
  const ref = db.collection('usage').doc(user.uid).collection('days').doc(centralDate());
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const used = snap.exists ? Number(snap.get('scans')) || 0 : 0;
    if (used >= SCAN_DAILY_LIMIT) {
      throw Object.assign(new Error(`Daily scan limit reached (${SCAN_DAILY_LIMIT}). It resets at midnight Central.`), { status: 429 });
    }
    tx.set(ref, { scans: FieldValue.increment(1), email: user.email || '', lastScanAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}


const DISTRESS_SYSTEM_PROMPT = `You are a distress-signal detector for real estate listings. You will receive a property description. Your only job is to output JSON, nothing else.

Look for language indicating seller motivation or property distress:
- "as-is," "handyman special," "TLC," "fixer," "cash only," "investor special"
- "corporate owned," "estate sale," "must sell," "motivated seller," "short sale"
- "gut," "fire damage," "uninhabitable," "condemned," "flashlight tour"

Output exactly this JSON structure and nothing else:
{
  "distress_detected": true or false,
  "distress_signals": ["list", "of", "exact", "phrases", "found"],
  "rehab_tier": "light" or "heavy" or "none",
  "confidence": "high" or "medium" or "low"
}`;

function estimateRehab(sqft, yearBuilt, rehabTier) {
  const currentYear = new Date().getFullYear();
  const age = currentYear - (yearBuilt || currentYear - 40);

  // $/sqft base rate keyed to the distress signal already detected from the
  // listing text via Claude above -- this is the actual fix. Previously this
  // function never looked at rehabTier at all, so a "handyman special, gut,
  // fire damage" listing and a move-in-ready listing of the same size and
  // age got an identical rehab guess. These per-sqft figures are rough
  // industry-standard flip rehab ranges (light cosmetic vs. mid vs. full
  // gut) -- not tied to 7 Pillars' real catalog costs, since that requires
  // an actual walkthrough (that's what the Live Walkthrough section is for).
  const RATE_BY_TIER = { none: 15, light: 30, heavy: 60 };
  const perSqft = RATE_BY_TIER[rehabTier] || RATE_BY_TIER.none;

  let base = sqft * perSqft;

  // Age adds systems risk (HVAC/electrical/plumbing/roof) on top of
  // whatever the cosmetic/distress-tier rate already covers -- an older
  // home can look "none detected" cosmetically and still need a furnace.
  base += age > 40 ? 6000 : age > 20 ? 2500 : 0;

  const unknownsBuffer = base * 0.25;
  return {
    base: Math.round(base),
    unknownsBuffer: Math.round(unknownsBuffer),
    total: Math.round(base + unknownsBuffer),
    perSqft,
    rehabTier: rehabTier || 'none',
  };
}

// --- Owner, sale history and listing-agent details ---------------------------
const isoDay = d => (d ? String(d).slice(0, 10) : null);
function cleanPhone(p) {
  const digits = String(p || '').replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '1') return digits.slice(1);
  return digits.length === 10 ? digits : (p ? String(p) : null);
}
/** Owner + recorded sales from a RentCast property record (county records). */
function ownerAndSales(record) {
  if (!record) return { owner: null, lastSale: null, saleHistory: [] };
  const o = record.owner || {};
  const names = Array.isArray(o.names) ? o.names.filter(Boolean) : [];
  const owner = names.length || o.type ? {
    names,
    type: o.type || null,
    mailingAddress: o.mailingAddress?.formattedAddress || null,
    occupied: typeof record.ownerOccupied === 'boolean' ? record.ownerOccupied : null
  } : null;
  const saleHistory = Object.values(record.history || {})
    .filter(h => h && /sale/i.test(h.event || '') && Number(h.price) > 0)
    .map(h => ({ date: isoDay(h.date), price: Number(h.price) }))
    .filter(h => h.date)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 8);
  let lastSale = record.lastSalePrice > 0 && record.lastSaleDate
    ? { date: isoDay(record.lastSaleDate), price: Number(record.lastSalePrice) } : null;
  if (!lastSale && saleHistory.length) lastSale = saleHistory[0];
  if (lastSale && !saleHistory.some(h => h.date === lastSale.date)) saleHistory.unshift(lastSale);
  return { owner, lastSale, saleHistory };
}
/** Listing agent, office and MLS details from a RentCast sale listing. */
function listingInfo(listing) {
  if (!listing) return null;
  const a = listing.listingAgent || {};
  const f = listing.listingOffice || {};
  const info = {
    status: listing.status || null,
    agentName: a.name || null, agentPhone: cleanPhone(a.phone), agentEmail: a.email || null, agentWebsite: a.website || null,
    officeName: f.name || null, officePhone: cleanPhone(f.phone), officeEmail: f.email || null,
    mlsName: listing.mlsName || null, mlsNumber: listing.mlsNumber || null,
    listedDate: isoDay(listing.listedDate), removedDate: isoDay(listing.removedDate),
    daysOnMarket: Number.isFinite(listing.daysOnMarket) ? listing.daysOnMarket : null,
    listPrice: Number(listing.price) || null
  };
  return Object.values(info).some(v => v !== null) ? info : null;
}
/**
 * Which price to start the analysis from: an active listing's asking price; for an
 * inactive listing, a recorded sale on or after the listing date (it sold); otherwise
 * the old asking price, labeled as such.
 */
function startingPrice(listing, lastSale) {
  const active = listing && String(listing.status || 'Active').toLowerCase() === 'active';
  if (active) return { price: Number(listing.price) || 0, source: 'listing' };
  const listed = isoDay(listing?.listedDate);
  if (lastSale && (!listing || !listed || lastSale.date >= listed)) return { price: lastSale.price, source: 'lastSale' };
  return { price: Number(listing?.price) || 0, source: listing ? 'inactiveListing' : 'none' };
}

/**
 * Pass the provider's comparables through with everything needed to judge them.
 * Choosing and grading comps happens in one place: valuation.js. These are listing
 * prices, not recorded sales, so no field here may be called a sold price or date.
 */
function compsForScan(comparables) {
  return (Array.isArray(comparables) ? comparables : [])
    .filter(c => c && Number(c.price) > 0)
    .slice(0, 25)
    .map(c => ({
      addr: c.formattedAddress || c.addressLine1 || null,
      price: Number(c.price),
      sqft: Number(c.squareFootage || c.squareFeet) || null,
      beds: Number(c.bedrooms) || null,
      baths: Number(c.bathrooms) || null,
      propertyType: c.propertyType || null,
      yearBuilt: Number(c.yearBuilt) || null,
      status: c.status || null,
      distance: Number.isFinite(c.distance) ? c.distance : null,
      daysOld: Number.isFinite(c.daysOld) ? c.daysOld : null,
      correlation: Number.isFinite(c.correlation) ? c.correlation : null,
      listedDate: isoDay(c.listedDate)
    }));
}
/** Size, beds, baths, year and type from the listing, the valuation or county records. Unknown stays null. */
function subjectFacts(listing, avm, record) {
  const sources = [listing, avm && avm.subjectProperty, avm, record];
  const pick = k => { for (const s of sources) if (s && s[k]) return s[k]; return null; };
  return { sqft: Number(pick('squareFootage')) || null, yearBuilt: Number(pick('yearBuilt')) || null,
    beds: Number(pick('bedrooms')) || null, baths: Number(pick('bathrooms')) || null, propertyType: pick('propertyType') };
}

http('kytalystScan', async (req, res) => {
  const origin = req.get('Origin');
  res.set('Vary', 'Origin');
  if (originAllowed(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Max-Age', '3600');
  }
  if (req.method === 'OPTIONS') {
    res.status(originAllowed(origin) ? 204 : 403).send('');
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Use POST' });
    return;
  }
  if (!originAllowed(origin)) {
    res.status(403).json({ error: 'This web address may not use the KYTALYST scanner' });
    return;
  }

  try {
    const user = await authorize(req);
    const address = String((req.body || {}).address || '').trim();
    if (!address) {
      res.status(400).json({ error: 'address is required' });
      return;
    }
    if (address.length > 200) {
      res.status(400).json({ error: 'address is too long' });
      return;
    }
    await countScan(user);

    const rentcastHeaders = { 'X-Api-Key': process.env.RENTCAST_API_KEY, Accept: 'application/json' };
    const encodedAddr = encodeURIComponent(address);

    // --- Listing lookup ---
    const listingRes = await fetch(
      `https://api.rentcast.io/v1/listings/sale?address=${encodedAddr}&limit=1`,
      { headers: rentcastHeaders }
    );

    let listing = null;
    let listingNotFound = false;

    if (listingRes.status === 404) {
      listingNotFound = true;
    } else if (!listingRes.ok) {
      throw new Error(`RentCast listings ${listingRes.status}`);
    } else {
      const listingData = await listingRes.json();
      listing = Array.isArray(listingData) ? listingData[0] : listingData?.[0];
      if (!listing) listingNotFound = true;
    }

    // --- AVM / comps (always) and the county property record (owner + sales), in parallel ---
    const [avmRes, recordRes] = await Promise.all([
      fetch(`https://api.rentcast.io/v1/avm/value?address=${encodedAddr}&compCount=20`, { headers: rentcastHeaders }),
      fetch(`https://api.rentcast.io/v1/properties?address=${encodedAddr}&limit=1`, { headers: rentcastHeaders })
        .catch(() => null)
    ]);
    if (!avmRes.ok) throw new Error(`RentCast AVM ${avmRes.status}`);
    const avmData = await avmRes.json();
    let record = null;
    if (recordRes && recordRes.ok) {
      try { const r = await recordRes.json(); record = Array.isArray(r) ? r[0] : r; } catch (_) {}
    } else if (recordRes && recordRes.status !== 404) {
      console.warn('RentCast property record', recordRes.status);
    }
    const { owner, lastSale, saleHistory } = ownerAndSales(record);
    const start = startingPrice(listing, lastSale);

    const { sqft, yearBuilt, beds, baths, propertyType } = subjectFacts(listing, avmData, record);
    const listPrice = listingNotFound ? 0 : start.price;
    const arv = avmData.price || 0;

    const comps = compsForScan(avmData.comparables);

    // --- Distress signals ---
    let distress = { distress_detected: false, distress_signals: [], rehab_tier: 'none', confidence: 'low' };
    if (listing?.description) {
      const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 300,
          system: DISTRESS_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: listing.description }],
        }),
      });
      if (claudeRes.ok) {
        const claudeData = await claudeRes.json();
        const text = claudeData.content?.find((b) => b.type === 'text')?.text || '{}';
        try { distress = JSON.parse(text.trim()); } catch (_) {}
      }
    }

    // No size on file means no rehab guess either.
    const rehab = sqft ? estimateRehab(sqft, yearBuilt, distress.rehab_tier) : null;

    res.status(200).json({
      address,
      sqft,
      yearBuilt,
      beds,
      baths,
      propertyType,
      listPrice,
      arv,
      listingNotFound,
      listingStatus: listingNotFound ? 'Not Actively Listed' : (listing?.status || 'Active'),
      priceSource: listingNotFound ? 'none' : start.source,
      owner,
      lastSale,
      saleHistory,
      listingInfo: listingInfo(listing),
      agentName: listing?.listingAgent?.name || null,
      officeName: listing?.listingOffice?.name || null,
      agentPhone: cleanPhone(listing?.listingAgent?.phone),
      agentEmail: listing?.listingAgent?.email || null,
      distressSignals: distress.distress_signals || [],
      rehabTier: distress.rehab_tier || 'none',
      rehab,
      comps,
    });

  } catch (err) {
    if (err.status && err.status < 500) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('kytalystScan failed:', err);
    res.status(500).json({ error: 'The property service is unavailable. Try again shortly.' });
  }
});

// Exposed for unit tests only.
module.exports._test = { ownerAndSales, listingInfo, startingPrice, cleanPhone, compsForScan, subjectFacts };
