/*
 * User-entered sold comps for $0/month analysis.
 * Reuses DealModel / RehabBudget. No personal buy-box limits apply here. Does not change those formulas.
 *
 * Size adjustment (same rule as listing comps):
 *   adjusted = round(soldPrice / compSqFt × subjectSqFt)
 * ARV low / mid / high = min / median / max of included adjusted values.
 * Never invents a subject size.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SoldComps = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STALE_DAYS = 180;
  const WIDE_SPREAD = 0.2;
  const MIN_COMPS = 3;
  const SIZE_LIMIT = 0.3; // a comp more than 30% bigger or smaller can't support a firm verdict
  const SOURCES = ['Agent / MLS', 'Zillow / Redfin', 'Other'];

  const Model = (typeof module === 'object' && module.exports) ? require('./deal-model.js')
    : (typeof globalThis !== 'undefined' ? globalThis.DealModel : undefined);
  const Budget = (typeof module === 'object' && module.exports) ? require('./rehab-budget.js')
    : (typeof globalThis !== 'undefined' ? globalThis.RehabBudget : undefined);

  const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const moneyRound = n => Math.round(n);

  function num(value) {
    if (value === '' || value === null || value === undefined || typeof value === 'boolean') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function positive(value) {
    const n = num(value);
    return n !== null && n > 0 ? n : null;
  }

  /** adjusted = round(soldPrice / compSqFt × subjectSqFt). Returns null if any size is missing. */
  function adjustComp(soldPrice, compSqFt, subjectSqFt) {
    const price = positive(soldPrice);
    const size = positive(compSqFt);
    const subject = positive(subjectSqFt);
    if (!price || !size || !subject) return null;
    return Math.round(price / size * subject);
  }

  function median(values) {
    const a = values.filter(n => Number.isFinite(n)).slice().sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : moneyRound((a[mid - 1] + a[mid]) / 2);
  }

  function parseDay(value) {
    if (!value) return null;
    const raw = String(value).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const d = new Date(raw + 'T12:00:00Z');
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function daysOld(soldDate, now) {
    const sold = parseDay(soldDate);
    if (!sold) return null;
    const today = now instanceof Date ? now : new Date(now || Date.now());
    return Math.floor((Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
      - Date.UTC(sold.getUTCFullYear(), sold.getUTCMonth(), sold.getUTCDate())) / 86400000);
  }

  function emptyComp() {
    return { address: '', soldPrice: '', soldDate: '', sqft: '', source: 'Agent / MLS', include: true };
  }

  function normalizeComp(row, subjectSqFt, now) {
    const src = row || {};
    const include = src.include !== false && src.include !== 'false' && src.include !== 0;
    const soldPrice = positive(src.soldPrice ?? src.price);
    const sqft = positive(src.sqft ?? src.squareFootage);
    const soldDate = src.soldDate || src.date || '';
    const age = daysOld(soldDate, now);
    const adjusted = include ? adjustComp(soldPrice, sqft, subjectSqFt) : null;
    const future = age !== null && age < 0;
    const subject = positive(subjectSqFt);
    const sizeOff = !!(sqft && subject && Math.abs(sqft - subject) / subject > SIZE_LIMIT);
    const valid = !!(include && soldPrice && sqft && parseDay(soldDate) && adjusted && !future);
    return {
      future, sizeOff, duplicate: false, isSubject: false,
      address: String(src.address || src.addr || '').trim(),
      soldPrice, sqft, soldDate: parseDay(soldDate) ? String(soldDate).slice(0, 10) : '',
      source: String(src.source || 'Other').trim() || 'Other',
      include, daysOld: age, adjustedValue: adjusted, valid,
      stale: age !== null && age > STALE_DAYS,
      missingDate: !parseDay(soldDate),
      pricePerSqft: soldPrice && sqft ? round(soldPrice / sqft) : null
    };
  }

  function rehabRange(input) {
    const src = input || {};
    const low = positive(src.rehabLow ?? src.low);
    const high = positive(src.rehabHigh ?? src.high);
    if (low && high) {
      const a = Math.min(low, high), b = Math.max(low, high);
      return { low: round(a), high: round(b), mid: round((a + b) / 2), kind: 'range',
        label: 'Hipshot ballpark estimate — not a bid' };
    }
    const amount = src.hipshot ?? src.amount ?? src.rehab;
    if (amount === '' || amount === null || amount === undefined) return null;
    if (!Budget) throw new Error('The deal calculator could not load.');
    const shot = Budget.hipshot(amount);
    return { low: shot.low, high: shot.high, mid: shot.amount, kind: 'hipshot',
      label: 'Hipshot ballpark estimate — not a bid' };
  }

  const placeKey = a => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  /** One house counts once, and the house being bought can't be its own comp. */
  function dropRepeats(rows, subjectAddress) {
    const places = new Set(), sales = new Set(), own = placeKey(subjectAddress);
    rows.forEach(c => {
      if (!c.valid) return;
      const place = placeKey(c.address), sale = [c.soldPrice, c.sqft, c.soldDate].join('|');
      if (place && own && place === own) { c.isSubject = true; c.valid = false; return; }
      if ((place && places.has(place)) || sales.has(sale)) { c.duplicate = true; c.valid = false; return; }
      if (place) places.add(place);
      sales.add(sale);
    });
    return rows;
  }

  function grade(valid, subjectSqFt) {
    const reasons = [];
    if (!positive(subjectSqFt)) {
      reasons.push('Enter the subject living square footage. Hipshot Pro never assumes a size.');
      return { strength: 'thin', hold: true, label: 'Thin — add subject sq ft', reasons };
    }
    if (valid.length < MIN_COMPS) {
      reasons.push(`Need ${MIN_COMPS} included sold comps with sold price, living sq ft and sold date.`);
      return { strength: 'thin', hold: true, label: 'Thin — add 3 recent sold comps', reasons };
    }
    const stale = valid.filter(c => c.stale);
    if (stale.length) {
      reasons.push(`${stale.length} included sold ${stale.length === 1 ? 'comp is' : 'comps are'} more than ${STALE_DAYS} days old.`);
    }
    const missingDate = valid.filter(c => c.missingDate);
    if (missingDate.length) reasons.push('Sold date is missing for at least one included comp.');
    const adjusted = valid.map(c => c.adjustedValue).sort((a, b) => a - b);
    const mid = median(adjusted);
    const spread = mid ? (adjusted[adjusted.length - 1] - adjusted[0]) / mid : 0;
    if (spread > WIDE_SPREAD) {
      reasons.push(`The included comps disagree by ${Math.round(spread * 100)}%.`);
    }
    const sizeOff = valid.filter(c => c.sizeOff);
    if (sizeOff.length) reasons.push(`${sizeOff.length} included ${sizeOff.length === 1 ? 'comp is' : 'comps are'} more than 30% bigger or smaller than this house.`);
    if (stale.length || missingDate.length) {
      return { strength: 'stale', hold: true, label: 'Stale — use sold comps from the last 180 days', reasons, spread };
    }
    if (spread > WIDE_SPREAD) {
      return { strength: 'wide', hold: true, label: 'Wide — comps spread too far apart', reasons, spread };
    }
    if (sizeOff.length) {
      return { strength: 'size', hold: true, label: 'Size mismatch — use homes closer in size', reasons, spread };
    }
    reasons.push('Three or more recent sold comps, size-adjusted to the subject.');
    return { strength: 'strong', hold: false, label: 'Strong — 3+ recent sold comps', reasons, spread };
  }

  function analyze(subject, comps, now) {
    const subjectSqFt = positive(subject && (subject.sqft ?? subject.squareFootage ?? subject.livingSqFt));
    const rows = dropRepeats((comps || []).map(c => normalizeComp(c, subjectSqFt, now)), subject && subject.address);
    const valid = rows.filter(c => c.valid);
    const adjusted = valid.map(c => c.adjustedValue);
    const strength = grade(valid, subjectSqFt);
    const arv = adjusted.length ? {
      low: Math.min(...adjusted),
      mid: median(adjusted),
      high: Math.max(...adjusted),
      median: median(adjusted),
      range: Math.max(...adjusted) - Math.min(...adjusted)
    } : null;
    return {
      subjectSqFt,
      rows,
      validCount: valid.length,
      arv,
      strength: strength.strength,
      strengthLabel: strength.label,
      strengthReasons: strength.reasons,
      holdVerdict: strength.hold,
      spread: strength.spread ?? null,
      method: 'Each included sold comp is adjusted by living sq ft: round(sold price ÷ comp sq ft × subject sq ft). ARV low / mid / high are the minimum, median and maximum of those adjusted values.',
      asOf: (now instanceof Date ? now : new Date(now || Date.now())).toISOString().slice(0, 10)
    };
  }

  function meetsTarget(purchasePrice, arv, rehab, assumptions) {
    if (!Model) throw new Error('The deal calculator could not load.');
    return Model.evaluate({ purchasePrice, arv, rehab, assumptions }).isDeal;
  }

  function figures(purchasePrice, arv, rehab, assumptions) {
    if (!Model) throw new Error('The deal calculator could not load.');
    return Model.evaluate({ purchasePrice, arv, rehab, assumptions });
  }

  /**
   * Conservative check: low ARV + high Hipshot rehab.
   * Optimistic check: high ARV + low Hipshot rehab.
   * Firm DEAL only when comps are strong and the conservative case still hits the target.
   */
  function verdict(analysis, deal) {
    const listed = deal.listingStatus !== 'offmarket';
    const asking = positive(deal.askingPrice);
    const rehab = deal.rehab;
    const assumptions = deal.assumptions;

    if (!analysis.subjectSqFt) {
      return { code: 'pending', label: 'NOT ENOUGH COMPS YET', isDeal: false, hold: true,
        next: 'Enter the subject living square footage. Size is never assumed.' };
    }
    if (!rehab) {
      return { code: 'pending', label: 'HIPSHOT NEEDED', isDeal: false, hold: true,
        next: 'Enter a Hipshot rehab range (low–high) or a single Hipshot amount. Hipshot is a ballpark estimate, not a bid.' };
    }
    if (!analysis.arv) {
      return { code: 'pending', label: 'NOT ENOUGH COMPS YET', isDeal: false, hold: true,
        next: analysis.strengthLabel + '. Add sold price, sq ft and sold date for each included comp.' };
    }

    const maoConservative = figures(asking || 1, analysis.arv.low, rehab.high, assumptions).mao;
    const maoMid = figures(asking || 1, analysis.arv.mid, rehab.mid, assumptions).mao;

    if (analysis.holdVerdict) {
      return { code: 'pending', label: analysis.strength === 'thin' ? 'NOT ENOUGH COMPS YET' : 'TOO CLOSE TO CALL',
        isDeal: false, hold: true, mao: maoConservative, maoMid,
        next: analysis.strengthReasons.join(' ') + ' The firm Deal verdict is on hold.' };
    }

    if (!asking) {
      if (listed) {
        return { code: 'pending', label: 'ENTER ASKING PRICE', isDeal: false, hold: true, mao: maoConservative, maoMid,
          next: 'Listed properties need an asking price. Max Offer still uses the conservative ARV and high Hipshot.' };
      }
      return { code: 'pending', label: 'MAX OFFER', isDeal: false, hold: false, mao: maoConservative, maoMid, offmarket: true,
        next: 'Off-market: this Maximum Offer is the purchase price that still hits your profit target at the low ARV and high Hipshot.' };
    }

    const conservativeDeal = meetsTarget(asking, analysis.arv.low, rehab.high, assumptions);
    const optimisticDeal = meetsTarget(asking, analysis.arv.high, rehab.low, assumptions);
    if (!optimisticDeal) {
      return { code: 'nodeal', label: 'NO DEAL', isDeal: false, hold: false, mao: maoConservative, maoMid,
        next: 'It misses your target even at the high ARV and low Hipshot.' };
    }
    if (!conservativeDeal) {
      return { code: 'pending', label: 'TOO CLOSE TO CALL', isDeal: false, hold: false, mao: maoConservative, maoMid,
        next: 'It works at the high ARV and low Hipshot, but not at the conservative low ARV and high Hipshot.' };
    }
    return { code: 'deal', label: 'DEAL', isDeal: true, hold: false, mao: maoConservative, maoMid,
      next: listed
        ? 'Listed: the asking price still hits your target at the low ARV and high Hipshot.'
        : 'Off-market: the seller asking price still hits your target at the low ARV and high Hipshot.' };
  }

  function profitRange(asking, analysis, rehab, assumptions) {
    if (!positive(asking) || !analysis.arv || !rehab) return null;
    const conservative = figures(asking, analysis.arv.low, rehab.high, assumptions);
    const mid = figures(asking, analysis.arv.mid, rehab.mid, assumptions);
    const optimistic = figures(asking, analysis.arv.high, rehab.low, assumptions);
    return {
      conservative: conservative.projectedProfit,
      mid: mid.projectedProfit,
      optimistic: optimistic.projectedProfit,
      low: Math.min(conservative.projectedProfit, optimistic.projectedProfit),
      high: Math.max(conservative.projectedProfit, optimistic.projectedProfit)
    };
  }

  function parseHandoff(search) {
    const params = new URLSearchParams(typeof search === 'string' ? search.replace(/^\?/, '') : '');
    let blob = {};
    const hipshotRaw = params.get('hipshot');
    if (hipshotRaw && hipshotRaw.trim().startsWith('{')) {
      try { blob = JSON.parse(hipshotRaw); } catch (_) { blob = {}; }
    }
    const pick = (...keys) => {
      for (const key of keys) {
        if (params.has(key) && params.get(key) !== '') return params.get(key);
        if (blob[key] !== undefined && blob[key] !== null && blob[key] !== '') return blob[key];
      }
      return '';
    };
    const hipshotAmount = hipshotRaw && !String(hipshotRaw).trim().startsWith('{') ? hipshotRaw : pick('hipshotAmount', 'rehab');
    const rehabLow = pick('rehabLow', 'rehab_low');
    const rehabHigh = pick('rehabHigh', 'rehab_high');
    const address = pick('address');
    const mode = String(pick('mode', 'useComps') || '').toLowerCase();
    const openComps = mode === 'comps' || mode === '1' || mode === 'true' || !!(rehabLow || rehabHigh || hipshotAmount || blob.address);
    return {
      address: String(address || ''),
      sqft: pick('sqft', 'squareFootage', 'livingSqFt'),
      beds: pick('beds', 'bedrooms'),
      baths: pick('baths', 'bathrooms'),
      listingStatus: String(pick('listingStatus', 'status') || '').toLowerCase() === 'offmarket' || pick('offmarket') === '1' ? 'offmarket' : 'listed',
      askingPrice: pick('askingPrice', 'asking', 'price'),
      rehabLow, rehabHigh, hipshot: hipshotAmount,
      openComps
    };
  }

  function evaluateDeal(input, now) {
    const subject = {
      address: input.address, sqft: input.sqft, beds: input.beds, baths: input.baths
    };
    const analysis = analyze(subject, input.comps, now);
    let rehab = null;
    try { rehab = rehabRange(input); } catch (_) { rehab = null; }
    const deal = {
      listingStatus: input.listingStatus === 'offmarket' ? 'offmarket' : 'listed',
      askingPrice: input.askingPrice,
      rehab,
      assumptions: input.assumptions
    };
    const call = verdict(analysis, deal);
    const asking = positive(input.askingPrice);
    const profits = profitRange(asking, analysis, rehab, input.assumptions);
    let conservative = null, mid = null;
    if (analysis.arv && rehab && asking) {
      try { conservative = figures(asking, analysis.arv.low, rehab.high, input.assumptions); } catch (_) {}
      try { mid = figures(asking, analysis.arv.mid, rehab.mid, input.assumptions); } catch (_) {}
    } else if (analysis.arv && rehab) {
      try { mid = figures(call.mao || 1, analysis.arv.mid, rehab.mid, input.assumptions); } catch (_) {}
    }
    return { analysis, rehab, verdict: call, profits, conservative, mid, asking };
  }

  return {
    STALE_DAYS, WIDE_SPREAD, MIN_COMPS, SOURCES,
    adjustComp, median, daysOld, emptyComp, normalizeComp, rehabRange,
    analyze, verdict, profitRange, parseHandoff, evaluateDeal
  };
});
