// The Get Lobang Word report (English, for the agent to review): Executive Summary,
// Group A, Group B, Market Comparison & References, Remarks. Built from a finished (or
// partly finished) run; every figure comes from analysis.js.

import { createDocx } from './docx.js';
import { formatRm, TRIM_FROM, MIN_RENTALS, MIN_DAYS_AHEAD, GROUP_A, GROUP_B, areaLooksWrong, compareLot } from './analysis.js';

const W = 9638; // text width of an A4 page with 2 cm margins, in twentieths of a point
const UNKNOWN = 'Unable to Determine';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]} (${DOW[d.getUTCDay()]})`;
}
export const pct = d => (d === null || d === undefined ? UNKNOWN : `${d.toFixed(2)}%`);
const LOT_TEXT = { intermediate: 'intermediate lot', corner: 'corner lot', end: 'end lot' };
function lotText(u) {
  const c = compareLot(u);
  return c ? ` (${LOT_TEXT[c.lot]}${c.assumed ? ' assumed – not stated in the file, please check' : u.lot_edited ? ' – set by the user' : ''})` : '';
}
const trimmed = m => m.ok && m.n >= TRIM_FROM;
const countText = n => `${n} comparable${n === 1 ? '' : 's'}${n < TRIM_FROM ? ' only – limited data' : ''}`;
const NO_REFERENCE = 'No market reference available';
const sqft = n => (n > 0 ? `${Math.round(n).toLocaleString('en-MY')} sq ft` : UNKNOWN);
export function rentText(rent) {
  if (!rent?.ok) return UNKNOWN;
  return `${formatRm(rent.average)} / month (average of ${rent.n} rental listings, ${formatRm(rent.low)} – ${formatRm(rent.high)})`;
}
export const SKIP_TEXT = {
  past: 'Auction date has passed',
  too_soon: `Auction is less than ${MIN_DAYS_AHEAD} days after the analysis date`,
  no_date: 'Auction date not found in the document',
};
const REASON_TEXT = { no_price: 'No price stated', no_link: 'No listing link', lot_differs: 'Different lot position – not counted', lot_unknown: 'Lot position not stated – not counted', not_from_search: 'Site not among Google Search results — not counted' };

// Units by outcome.
export function sortRun(run) {
  const units = run.units || [];
  const done = units.filter(u => u.status === 'done');
  const byDiscount = (a, b) => (b.result.discount ?? -1) - (a.result.discount ?? -1);
  return {
    total: units.length,
    skipped: units.filter(u => u.status === 'skipped'),
    done,
    A: done.filter(u => u.result.group === 'A').sort(byDiscount),
    B: done.filter(u => u.result.group === 'B').sort(byDiscount),
    below: done.filter(u => u.result.group === 'below').sort(byDiscount),
    insufficient: done.filter(u => u.result.group === 'insufficient'),
    open: units.filter(u => u.status === 'pending' || u.status === 'failed'),
  };
}

function unitTable(doc, u) {
  const r = u.result;
  doc.table([
    ['1. Property Address', u.address],
    ['2. Property Type', `${u.type || UNKNOWN}${lotText(u)}`],
    ['3. Built-up Area', `${sqft(u.built_up)}${u.built_up_edited ? ' (corrected by the user)' : areaLooksWrong(u) || u.built_up_check ? ' (please verify against the listing file)' : ''}`],
    ['4. Auction Reserve Price', formatRm(u.reserve)],
    ['5. Auction Date', longDate(u.auction_date) || UNKNOWN],
    ['6. Auction Time', u.auction_time || UNKNOWN],
    ['7. Tenure', u.tenure || UNKNOWN],
    ['8. Market Reference Price', r.market.ok ? `${formatRm(r.market.price)} (asking prices, ${countText(r.market.n)})` : NO_REFERENCE],
    ['9. Discount Percentage', pct(r.discount)],
    ['10. Estimated Rental', rentText(r.rent)],
  ], { widths: [2900, W - 2900], labelColumn: true });
}

function listingRows(listings, market, priceLabel) {
  let lowDone = false, highDone = false;
  return [
    ['#', 'Project / address', 'Built-up', priceLabel, 'Source', 'In the average?'],
    ...listings.map((l, i) => {
      let used = l.counted ? 'Yes' : REASON_TEXT[l.reason] || 'Not counted';
      if (l.counted && market && trimmed(market) && !lowDone && l.price === market.lowest) { used = 'Lowest – excluded'; lowDone = true; }
      else if (l.counted && market && trimmed(market) && !highDone && l.price === market.highest) { used = 'Highest – excluded'; highDone = true; }
      return [String(i + 1), [l.name || '—', l.lot ? ` · ${LOT_TEXT[l.lot]}` : '', l.rooms ? ` · ${l.rooms} rooms` : '', l.furnishing ? ` · ${l.furnishing}` : ''].join(''), l.built_up > 0 ? `${Math.round(l.built_up).toLocaleString('en-MY')} sq ft` : '—', formatRm(l.price), l.url ? [{ text: l.source || l.host || 'Link', link: l.url }] : (l.source || '—'), used];
    }),
  ];
}
const LISTING_WIDTHS = [400, 3100, 1150, 1450, 1700, W - 400 - 3100 - 1150 - 1450 - 1700];

function references(doc, u, label) {
  const r = u.result;
  doc.heading(`${label}. ${u.address}`, 2);
  doc.para([{ text: 'Comparable properties for sale (advertised asking prices)', bold: true }]);
  if (r.comparables.length) doc.table(listingRows(r.comparables, r.market, 'Asking price'), { header: true, widths: LISTING_WIDTHS });
  else doc.para('No comparable listings were found.');
  const how = trimmed(r.market)
    ? `${r.market.n} listings counted; the highest (${formatRm(r.market.highest)}) and the lowest (${formatRm(r.market.lowest)}) are excluded; the average of the other ${r.market.n - 2} is ${formatRm(r.market.price)}`
    : r.market.n === 1 ? `only 1 listing counted; its asking price, ${formatRm(r.market.price)}, is used as the reference (limited data)`
      : `only ${r.market.n} listings counted, fewer than ${TRIM_FROM}, so none is excluded; their average is ${formatRm(r.market.price)} (limited data)`;
  if (r.market.ok) doc.para(`Calculation: ${how}. Discount = (${formatRm(r.market.price)} − ${formatRm(u.reserve)}) ÷ ${formatRm(r.market.price)} × 100% = ${pct(r.discount)}.`);
  doc.para([{ text: 'Rental listings', bold: true }]);
  if (r.rentals.length) doc.table(listingRows(r.rentals, null, 'Monthly rent'), { header: true, widths: LISTING_WIDTHS });
  else doc.para('No rental listings were found.');
  if (r.sources?.length) {
    doc.para([{ text: 'Google Search sources used by Gemini: ', bold: true }, ...r.sources.flatMap((s, i) => [i ? ' · ' : '', { text: s.title || `Source ${i + 1}`, link: s.uri }])]);
  }
  if (r.notes) doc.para([{ text: 'Gemini\'s note: ', bold: true }, { text: r.notes, italic: true }]);
}

export function buildReport(run) {
  const g = sortRun(run);
  const doc = createDocx();
  const models = [...new Set([run.read_model, ...g.done.map(u => u.model)].filter(Boolean))];
  doc.title('Get Lobang – Auction Property Analysis Report');
  doc.para([{ text: `KK Property · Analysis date: ${longDate(run.run_date)} · Files: ${(run.files || []).map(f => f.name).join(', ')}`, color: '595959' }]);
  doc.para([{ text: 'Market reference prices are averages of advertised asking prices found online, not transacted prices. Please check every listing link before relying on a figure.', italic: true, color: '595959' }]);

  doc.heading('Part 1: Executive Summary');
  const past = g.skipped.filter(u => u.skip?.reason === 'past').length;
  const soon = g.skipped.filter(u => u.skip?.reason === 'too_soon').length;
  const nodate = g.skipped.filter(u => u.skip?.reason === 'no_date').length;
  doc.table([
    ['Total auction properties in the files', String(g.total)],
    [`Not analysed – auction date passed / within ${MIN_DAYS_AHEAD} days / date not found`, `${g.skipped.length} (${past} / ${soon} / ${nodate})`],
    ['Analysed', String(g.done.length)],
    [`Group A – ${GROUP_A}% or above discount`, String(g.A.length)],
    [`Group B – ${GROUP_B}% to ${(GROUP_A - 0.01).toFixed(2)}% discount`, String(g.B.length)],
    [`Below ${GROUP_B}% discount`, String(g.below.length)],
    ['No market reference (no comparable found)', String(g.insufficient.length)],
    ...(g.open.length ? [['Not completed (stopped or failed)', String(g.open.length)]] : []),
  ], { widths: [6600, W - 6600], labelColumn: true });

  doc.heading(`Part 2: Group A – ${GROUP_A}% or Above Discount`);
  if (!g.A.length) doc.para('None in this analysis.');
  g.A.forEach((u, i) => { doc.heading(`A${i + 1}. ${u.project || u.address}`, 2); unitTable(doc, u); });

  doc.heading(`Part 3: Group B – ${GROUP_B}% to ${(GROUP_A - 0.01).toFixed(2)}% Discount`);
  if (!g.B.length) doc.para('None in this analysis.');
  g.B.forEach((u, i) => { doc.heading(`B${i + 1}. ${u.project || u.address}`, 2); unitTable(doc, u); });

  doc.pageBreak();
  doc.heading('Part 4: Market Comparison & References');
  if (!g.A.length && !g.B.length) doc.para('No property qualified, so there are no references to show.');
  g.A.forEach((u, i) => references(doc, u, `A${i + 1}`));
  g.B.forEach((u, i) => references(doc, u, `B${i + 1}`));

  doc.heading('Part 5: Remarks');
  doc.para([
    '• Market Reference Price = average asking price of comparable listings for sale. ',
    `With ${TRIM_FROM} or more comparables the highest and the lowest are excluded first; with 1 to ${TRIM_FROM - 1} all of them are averaged and the figure is marked "limited data"; with none, no market reference is given. `,
    `Estimated Rental is the average of at least ${MIN_RENTALS} rental listings, otherwise "${UNKNOWN}".`,
  ].join(''));
  doc.para('• Listings were found by Google Gemini with Google Search' + (models.length ? ` (${models.join(', ')})` : '') + '. A listing counts only when it has a price, a link, and its site was among the Google Search results. Listings can be outdated, duplicated or mis-described: check the links.');
  doc.para('• Like is compared with like: intermediate and end lots are compared only with intermediate and end lots, and a corner lot only with corner lots. A listing that does not state its position is never counted for a corner lot.');
  const assumed = [...g.done].filter(u => compareLot(u)?.assumed);
  if (assumed.length) doc.para(`• Lot position not stated in the file, taken as intermediate – please check: ${assumed.map(u => u.address).join('; ')}.`);
  doc.para('• Asking prices are not transacted prices. The interior condition of auction properties and vacant possession are not verified by this report.');
  doc.para(`• Only properties with an auction date at least ${MIN_DAYS_AHEAD} days after the analysis date are analysed.`);
  const flagged = (run.units || []).filter(u => u.status !== 'skipped' && !u.reserve_found);
  if (flagged.length) {
    doc.para([{ text: 'Reserve price not found word-for-word in the Word file — please check against the original:', bold: true }]);
    doc.table([['Property', 'Reserve price read', 'File'], ...flagged.map(u => [u.address, formatRm(u.reserve), u.file])], { header: true, widths: [5400, 1900, W - 7300] });
  }
  const thin = [...g.A, ...g.B].filter(u => !trimmed(u.result.market));
  if (thin.length) {
    doc.para([{ text: `Limited data – the discount rests on fewer than ${TRIM_FROM} comparables, so check these first:`, bold: true }]);
    doc.table([['Property', 'Group', 'Discount', 'Comparables'], ...thin.map(u => [u.address, u.result.group, pct(u.result.discount), String(u.result.market.n)])], { header: true, widths: [5600, 1000, 1500, W - 8100] });
  }
  if (g.below.length) {
    doc.para([{ text: `Below ${GROUP_B}% discount (not recommended this round):`, bold: true }]);
    doc.table([['Property', 'Reserve', 'Market reference', 'Discount'], ...g.below.map(u => [u.address, formatRm(u.reserve), `${formatRm(u.result.market.price)} (${countText(u.result.market.n)})`, pct(u.result.discount)])], { header: true, widths: [4800, 1600, 1800, W - 8200] });
  }
  if (g.insufficient.length) {
    doc.para([{ text: 'No market reference available (no comparable listing found):', bold: true }]);
    doc.table([['Property', 'Reserve', 'Auction date', 'Market reference'], ...g.insufficient.map(u => [u.address, formatRm(u.reserve), longDate(u.auction_date), NO_REFERENCE])], { header: true, widths: [4800, 1500, 1900, W - 8200] });
  }
  if (g.skipped.length) {
    doc.para([{ text: 'Not analysed because of the auction date:', bold: true }]);
    doc.table([['Property', 'Auction date', 'Reason'], ...g.skipped.map(u => [u.address, longDate(u.auction_date) || u.auction_date_text || '—', SKIP_TEXT[u.skip?.reason] || '—'])], { header: true, widths: [5000, 2000, W - 7000] });
  }
  if (g.open.length) {
    doc.para([{ text: 'Not completed (analysis stopped or Gemini could not answer):', bold: true }]);
    doc.table([['Property', 'Auction date', 'Status'], ...g.open.map(u => [u.address, longDate(u.auction_date), u.status === 'failed' ? `Failed: ${u.error?.kind || 'error'}` : 'Not started'])], { header: true, widths: [5000, 2000, W - 7000] });
  }
  return doc.bytes();
}
