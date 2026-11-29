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
  const sqftUsed = sqft || 1600;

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

  let base = sqftUsed * perSqft;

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

// Filter and score comps for similarity to subject property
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

function filterComps(comparables, subjectSqft, subjectBeds, subjectBaths) {
  if (!comparables || comparables.length === 0) return [];

  const scored = comparables
    .filter(c => c.price && c.price > 0)
    .map(c => {
      let score = 0;
      const cSqft = c.squareFootage || c.squareFeet || 0;
      const cBeds = c.bedrooms || 0;
      const cBaths = c.bathrooms || 0;

      // Sqft similarity — penalize if more than 25% off
      if (subjectSqft && cSqft) {
        const sqftDiff = Math.abs(cSqft - subjectSqft) / subjectSqft;
        if (sqftDiff <= 0.10) score += 40;
        else if (sqftDiff <= 0.20) score += 25;
        else if (sqftDiff <= 0.30) score += 10;
        else score -= 20; // too different
      }

      // Bedroom match
      if (subjectBeds && cBeds) {
        if (cBeds === subjectBeds) score += 30;
        else if (Math.abs(cBeds - subjectBeds) === 1) score += 10;
        else score -= 15;
      }

      // Bathroom match
      if (subjectBaths && cBaths) {
        if (Math.abs(cBaths - subjectBaths) <= 0.5) score += 20;
        else if (Math.abs(cBaths - subjectBaths) <= 1) score += 5;
        else score -= 10;
      }

      // Recency — prefer sales within 6 months
      if (c.listedDate || c.soldDate) {
        const saleDate = new Date(c.soldDate || c.listedDate);
        const monthsAgo = (Date.now() - saleDate) / (1000 * 60 * 60 * 24 * 30);
        if (monthsAgo <= 3) score += 15;
        else if (monthsAgo <= 6) score += 8;
      }

      return { ...c, _score: score };
    })
    .sort((a, b) => b._score - a._score);

  // Take top candidates then remove price outliers
  const candidates = scored.slice(0, 10);
  if (candidates.length < 2) return candidates.slice(0, 3);

  const prices = candidates.map(c => c.price).sort((a, b) => a - b);
  const median = prices[Math.floor(prices.length / 2)];
  const filtered = candidates.filter(c => {
    const pctOff = Math.abs(c.price - median) / median;
    return pctOff <= 0.20; // drop anything more than 20% from median
  });

  return (filtered.length >= 2 ? filtered : candidates).slice(0, 3).map(c => ({
    addr: c.formattedAddress || c.addressLine1 || 'Comp',
    price: c.price || 0,
    sqft: c.squareFootage || c.squareFeet || null,
    beds: c.bedrooms || null,
    baths: c.bathrooms || null,
    soldDate: c.soldDate || c.listedDate || null,
  }));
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
      fetch(`https://api.rentcast.io/v1/avm/value?address=${encodedAddr}`, { headers: rentcastHeaders }),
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

    const sqft = listing?.squareFootage || avmData?.squareFootage || 1500;
    const yearBuilt = listing?.yearBuilt || avmData?.yearBuilt || null;
    const beds = listing?.bedrooms || avmData?.bedrooms || null;
    const baths = listing?.bathrooms || avmData?.bathrooms || null;
    const listPrice = listingNotFound ? 0 : start.price;
    const arv = avmData.price || 0;

    // Filter comps by similarity — beds, baths, sqft, price outlier removal
    const comps = filterComps(avmData.comparables, sqft, beds, baths);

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

    const rehab = estimateRehab(sqft, yearBuilt, distress.rehab_tier);

    res.status(200).json({
      address,
      sqft,
      yearBuilt,
      beds,
      baths,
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
module.exports._test = { ownerAndSales, listingInfo, startingPrice, cleanPhone };
