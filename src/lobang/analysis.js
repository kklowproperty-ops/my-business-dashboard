// Get Lobang: the rules of the auction (Lelong) analysis, as plain functions so the tests can
// check them. Gemini only reads the Word files and finds listings with Google Search; every
// figure in the report (market reference price, discount, group, rent) is worked out here,
// from the listings Gemini found, never taken from Gemini's own words.
//
// The analysis date is today on this computer (the auction dates are about now, like the
// CRM's appointments), not a date from a workbook.

import { addDays, daysBetween, isIsoDate } from '../core/dates.js';

export const MIN_DAYS_AHEAD = 3;     // the auction must be at least this many days after the analysis date
export const TRIM_FROM = 5;          // this many for-sale listings or more: the highest and lowest are dropped; fewer: all are averaged
export const MIN_RENTALS = 3;        // fewer rental listings than this: rent "Unable to Determine"
export const GROUP_A = 20;           // discount of this percentage or more
export const GROUP_B = 15;           // … or more, below GROUP_A

// ---- auction date rule ----

// { ok: true } or { ok: false, reason: 'no_date' | 'past' | 'too_soon', days }.
export function auctionCheck(auctionDate, runDate) {
  if (!isIsoDate(auctionDate)) return { ok: false, reason: 'no_date' };
  const days = daysBetween(runDate, auctionDate);
  if (days < 0) return { ok: false, reason: 'past', days };
  if (days < MIN_DAYS_AHEAD) return { ok: false, reason: 'too_soon', days };
  return { ok: true, days };
}
export const earliestAuction = runDate => addDays(runDate, MIN_DAYS_AHEAD);

// ---- money ----

// "RM 350,000.00", "350000", 350000 → 350000; anything else → 0.
export function parseRm(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0;
  const s = String(value ?? '').replace(/RM|MYR|,|\s/gi, '');
  const m = /^(\d+(?:\.\d+)?)(k|mil|m)?$/i.exec(s);
  if (!m) return 0;
  const mult = !m[2] ? 1 : /k/i.test(m[2]) ? 1e3 : 1e6;
  return Math.round(Number(m[1]) * mult * 100) / 100;
}

export function formatRm(n) {
  if (!(n > 0)) return '—';
  return `RM ${Math.round(n).toLocaleString('en-MY')}`;
}

// Does the reserve price Gemini read appear in the Word file's own text? (Catches a misread
// or invented figure.) Looks for the whole-ringgit digits, with or without separators.
export function priceInText(price, text) {
  const n = Math.round(parseRm(price));
  if (!n) return false;
  const digits = String(text || '').replace(/(\d)[,\s.](?=\d{3}\b)/g, '$1');
  return new RegExp(`(^|[^\\d])${n}([^\\d]|$)`).test(digits) || new RegExp(`(^|[^\\d])${n}\\.\\d{2}([^\\d]|$)`).test(digits);
}

// ---- built-up area ----

// "2,088.9 sq ft" → 2088.9; "194 sq metres" → square feet; square feet win when both are given.
export function parseArea(text) {
  const s = String(text || '');
  const find = unit => { const m = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:${unit})`, 'i').exec(s); return m ? Number(m[1].replace(/,/g, '')) : 0; };
  const feet = find('sq\\.?\\s*f|square\\s*f|kaki|s\\.f|sf\\b');
  if (feet > 0) return feet;
  const metres = find('sq\\.?\\s*m|square\\s*m|m2|m²|met(?:er|re)');
  return metres > 0 ? Math.round(metres * 10.7639 * 10) / 10 : 0;
}

// The area from the document's own words when those words really are in the file; otherwise
// Gemini's number, marked to be checked. { built_up, check }.
export function areaFromFile(written, number, fileText) {
  const flat = v => String(v || '').replace(/\s+/g, '').toLowerCase();
  const area = parseArea(written);
  if (area && flat(fileText).includes(flat(written))) return { built_up: area, check: false };
  return { built_up: number || 0, check: number > 0 };
}

// A size that cannot be right for a terrace house, flat and the like (a lost decimal point,
// or the land or lot number read as the area).
export function areaLooksWrong(u) {
  if (!(u.built_up > 0) || u.built_up_edited) return false;
  if (u.built_up < 150) return true;
  return u.built_up > 8000 && /terrace|teres|link|town|cluster|semi|apartment|pangsapuri|condo|kondo|flat|studio|service/i.test(u.type || '');
}

// ---- lot position: like is compared with like ----

export const LOTS = ['intermediate', 'corner', 'end'];

// An end lot is compared as an intermediate one (the owner's rule); only corner lots stand apart.
export const sameLotGroup = (a, b) => (a === 'corner') === (b === 'corner');

// 'corner', 'end', 'intermediate' or '' from words such as "Corner lot", "Lot tepi", "角头".
export function lotOf(text) {
  const s = String(text || '');
  if (/\bcorner\b|\bsudut\b|角头|角頭/i.test(s)) return 'corner';
  if (/\bend[\s-]*(?:lot|unit|terrace)s?\b|^\s*end\s*$|\bhujung\b|\btepi\b|边间|邊間/i.test(s)) return 'end';
  if (/\binter(?:mediate)?\b|\bmiddle\b|\btengah\b|中间|中間/i.test(s)) return 'intermediate';
  return '';
}

// A unit's lot position, for choosing its comparables (sameLotGroup): { lot, assumed }, or null when the rule
// does not apply (flats, bungalows, land). A landed house or shop whose file does not say is taken
// as intermediate, the careful choice: dearer corner lots would make the discount look bigger.
export function compareLot(u) {
  if (/apartment|pangsapuri|condo|kondo|\bflat|studio|service|bungalow|banglo|vacant|\bland\b/i.test(u?.type || '')) return null;
  if (LOTS.includes(u?.lot)) return { lot: u.lot, assumed: false };
  return /terrace|teres|link|town|cluster|kluster|semi|shop|kedai/i.test(u?.type || '') ? { lot: 'intermediate', assumed: true } : null;
}

// ---- market reference, discount, group, rent ----

// Listings that count: a price, a web address, and a site that Google Search actually
// returned for this question (no search sources at all → nothing counts). For a corner lot
// only listings that say corner lot count; for an intermediate or end lot every listing counts
// except corner lots (advertisements name a corner lot).
export function checkListings(list, groundedHosts, priceField, lot = '') {
  const hosts = groundedHosts instanceof Set ? groundedHosts : new Set(groundedHosts || []);
  return (Array.isArray(list) ? list : []).slice(0, 30).map(raw => {
    const x = cleanListing(raw, priceField);
    const host = hostOf(x.url);
    let reason = '';
    if (!(x.price > 0)) reason = 'no_price';
    else if (!host) reason = 'no_link';
    else if (![...hosts].some(h => host === h || host.endsWith(`.${h}`) || h.endsWith(`.${host}`))) reason = 'not_from_search';
    else if (lot && x.lot && !sameLotGroup(x.lot, lot)) reason = 'lot_differs';
    else if (lot === 'corner' && !x.lot) reason = 'lot_unknown';
    return { ...x, host, counted: !reason, reason };
  });
}

function cleanListing(raw, priceField) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
  return {
    name: str(o.project_or_address || o.name || o.address),
    type: str(o.property_type, 80),
    // The advertisement's own title and address come first: they name a corner lot most plainly.
    lot: ['corner', 'end'].find(l => l === lotOf(`${o.project_or_address || ''} ${o.property_type || ''} ${o.url || ''}`)) || lotOf(o.lot_type),
    built_up: parseRm(o.built_up_sqft),
    rooms: str(o.bedrooms, 40),
    furnishing: str(o.furnishing, 60),
    price: parseRm(o[priceField]),
    source: str(o.source_site, 80),
    url: str(o.url, 600),
  };
}

export function hostOf(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch { return ''; }
}

// The sites Google Search returned while Gemini answered (its grounding sources).
export function groundedHosts(json) {
  const chunks = json?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  const out = new Set();
  for (const c of Array.isArray(chunks) ? chunks : []) {
    const title = String(c?.web?.title || '').toLowerCase().trim().replace(/^www\./, '');
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(title)) out.add(title);
    const h = hostOf(c?.web?.uri);
    if (h && !/vertexaisearch|googleusercontent|google\.com$/.test(h)) out.add(h);
  }
  return out;
}

// TRIM_FROM counted listings or more: drop the highest and the lowest asking price and average
// the rest. One to four: average them all (the page and the report say how few there were).
// None: { ok: false } — no market reference.
export function marketReference(listings) {
  const used = listings.filter(l => l.counted).map(l => l.price).sort((a, b) => a - b);
  if (!used.length) return { ok: false, n: 0 };
  const kept = used.length >= TRIM_FROM ? used.slice(1, -1) : used;
  const price = Math.round(kept.reduce((s, p) => s + p, 0) / kept.length);
  return { ok: true, n: used.length, price, lowest: used[0], highest: used[used.length - 1] };
}

// (Market reference − reserve) ÷ market reference × 100, to two decimals.
export function discountPercent(marketPrice, reserve) {
  if (!(marketPrice > 0) || !(reserve > 0)) return null;
  return Math.round(((marketPrice - reserve) / marketPrice) * 10_000) / 100;
}

export function groupFor(discount) {
  if (discount === null || discount === undefined) return 'insufficient';
  if (discount >= GROUP_A) return 'A';
  if (discount >= GROUP_B) return 'B';
  return 'below';
}

export function rentEstimate(rentals) {
  const used = rentals.filter(l => l.counted).map(l => l.price).sort((a, b) => a - b);
  if (used.length < MIN_RENTALS) return { ok: false, n: used.length };
  return { ok: true, n: used.length, average: Math.round(used.reduce((s, p) => s + p, 0) / used.length), low: used[0], high: used[used.length - 1] };
}

// ---- Gemini's answers ----

// The first JSON object in an answer (Gemini may wrap it in ``` fences or add a sentence).
export function parseJsonAnswer(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

// The units Gemini read from one Word file, cleaned: anything without an address is dropped.
export function cleanUnits(answer, fileName) {
  const list = Array.isArray(answer?.units) ? answer.units : [];
  const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
  return list.slice(0, 300).map(u => ({
    file: fileName,
    address: str(u?.address, 400),
    project: str(u?.project_name, 120),
    area: str(u?.area, 120),
    type: str(u?.property_type, 120),
    lot: lotOf(u?.lot_position) || lotOf(u?.property_type),
    built_up: parseRm(u?.built_up_sqft),
    built_up_text: str(u?.built_up_as_written, 120),
    land_area: str(u?.land_area, 80),
    rooms: str(u?.bedrooms, 40),
    reserve: parseRm(u?.reserve_price_rm),
    auction_date: isIsoDate(str(u?.auction_date, 10)) ? str(u?.auction_date, 10) : '',
    auction_date_text: str(u?.auction_date_as_written, 80),
    auction_time: str(u?.auction_time, 40),
    tenure: str(u?.tenure, 60),
    title_type: str(u?.title_type, 80),
  })).filter(u => u.address);
}

// ---- requests ----

const S = (description, nullable = false) => ({ type: 'STRING', description, ...(nullable ? { nullable: true } : {}) });
const N = description => ({ type: 'NUMBER', description, nullable: true });

export const UNITS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    units: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          address: S('Full property address exactly as written in the document'),
          project_name: S('Housing project, taman or building name, empty if not stated'),
          area: S('Town or district, e.g. Johor Bahru, Skudai'),
          property_type: S('Property type as written, e.g. Double Storey Terrace House, Condominium'),
          lot_position: S('Corner lot, end lot or intermediate lot, only if the document says so; empty if not stated'),
          built_up_sqft: N('Built-up area in square feet; convert from square metres if only that is given; null if not stated'),
          built_up_as_written: S('Built-up area exactly as written in the document, number and unit with every comma and decimal point, e.g. 2,088.9 sq ft; empty if not stated'),
          land_area: S('Land area as written, empty if not stated'),
          bedrooms: S('Number of bedrooms if stated, else empty'),
          reserve_price_rm: N('Auction reserve price in ringgit as a plain number'),
          auction_date: S('Auction date as YYYY-MM-DD, empty if not stated'),
          auction_date_as_written: S('Auction date exactly as written in the document'),
          auction_time: S('Auction time as written, e.g. 10:30 AM, empty if not stated'),
          tenure: S('Freehold or Leasehold (with years if stated), empty if not stated'),
          title_type: S('Title type if stated (individual, strata, master title), else empty'),
        },
        required: ['address', 'reserve_price_rm', 'auction_date'],
      },
    },
  },
  required: ['units'],
};

export function unitsPrompt(fileName, text) {
  return [
    'You read Malaysian auction (Lelong) property listing documents.',
    'List every auction property in the document below. Copy facts only from the document: never guess or add an address, price, date, time, size or tenure that is not written there. Leave a field empty or null when the document does not state it.',
    'Dates in Malaysia are written day first. Give the reserve price as a plain number in ringgit. Keep decimal points: 2,088.9 is 2088.9, not 20889. Do not give the land area or a lot number as the built-up area.',
    `Document: ${fileName}`,
    '--- DOCUMENT TEXT ---',
    text,
    '--- END ---',
  ].join('\n');
}

export function researchPrompt(u) {
  const lot = compareLot(u)?.lot;
  const name = { intermediate: 'intermediate (middle) lot', corner: 'corner lot', end: 'end lot' }[lot];
  const facts = [
    `Address: ${u.address}`,
    u.project && `Project: ${u.project}`,
    u.area && `Area: ${u.area}`,
    u.type && `Property type: ${u.type}`,
    name && `Lot position: ${name}`,
    u.built_up && !areaLooksWrong(u) && `Built-up area: ${u.built_up} sq ft`,
    u.land_area && `Land area: ${u.land_area}`,
    u.rooms && `Bedrooms: ${u.rooms}`,
    u.tenure && `Tenure: ${u.tenure}`,
  ].filter(Boolean).join('\n');
  return [
    'You are a Malaysian property market researcher. Use Google Search to find real listings that are advertised right now on Malaysian property sites (for example PropertyGuru, iProperty, Mudah, EdgeProp, iBilik).',
    'Subject property (an auction unit):',
    facts,
    '',
    'Find:',
    '1. Properties FOR SALE that are comparable: same project or a very close neighbourhood, same property type, similar built-up area and room count. Prefer the same project. Aim for at least five, up to ten.',
    name && `   Compare like with like: the subject is ${lot === 'corner' ? 'a' : 'an'} ${name}, so list only ${lot === 'corner' ? 'corner lot properties for sale, not intermediate or end lots' : 'intermediate and end lot properties for sale, not corner lots'}. Give the lot position in lot_type (corner, end or intermediate) only when the advertisement states it, otherwise leave it empty.`,
    '2. Properties FOR RENT in the same project or close by that are comparable, with their monthly rent. Aim for at least three.',
    '',
    'Rules: only listings you actually found in the search results, each with its own listing web address. Asking prices only: never use transacted prices, auction prices or valuations, and never invent a listing, price or address. Leave out listings that are clearly not comparable. If you cannot find enough, return fewer — an empty list is fine.',
    'Answer with JSON only, in this shape:',
    '{"for_sale":[{"project_or_address":"","property_type":"","lot_type":"","built_up_sqft":null,"bedrooms":"","asking_price_rm":null,"source_site":"","url":""}],',
    ' "for_rent":[{"project_or_address":"","property_type":"","built_up_sqft":null,"bedrooms":"","furnishing":"","monthly_rent_rm":null,"source_site":"","url":""}],',
    ' "notes":"anything the reader should know, e.g. few listings in this project"}',
  ].filter(l => l !== undefined).join('\n');
}

// One unit's research answer turned into the report's figures.
export function analyseResearch(unit, answer, hosts) {
  const comparables = checkListings(answer?.for_sale, hosts, 'asking_price_rm', compareLot(unit)?.lot);
  const rentals = checkListings(answer?.for_rent, hosts, 'monthly_rent_rm');
  const market = marketReference(comparables);
  const discount = market.ok ? discountPercent(market.price, unit.reserve) : null;
  return {
    comparables, rentals, market, discount,
    group: groupFor(discount),
    rent: rentEstimate(rentals),
    notes: String(answer?.notes ?? '').trim().slice(0, 600),
  };
}
