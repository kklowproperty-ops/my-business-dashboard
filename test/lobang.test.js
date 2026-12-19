// Get Lobang: reading and writing Word files, the auction-date rule, the market reference
// price, discount and groups, the check that listings came from Google Search, and the
// report. All property data here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { createDocx, readDocxText, unzipEntry, documentXmlText, crc32, zip } from '../src/lobang/docx.js';
import { auctionCheck, earliestAuction, parseRm, priceInText, checkListings, groundedHosts, marketReference, discountPercent, groupFor, rentEstimate, parseJsonAnswer, cleanUnits, analyseResearch, researchPrompt, unitsPrompt } from '../src/lobang/analysis.js';
import { lotOf, compareLot, parseArea, areaFromFile, areaLooksWrong } from '../src/lobang/analysis.js';
import { readUnits, researchUnit } from '../src/lobang/research.js';
import { buildReport, sortRun } from '../src/lobang/report.js';
import { cleanRun, createLobangStore, LOBANG_VERSION } from '../src/lobang/store.js';

// A zip whose one entry is deflated, as Word writes it.
function deflatedZip(name, text) {
  const enc = new TextEncoder(), nameBytes = enc.encode(name), raw = enc.encode(text), data = deflateRawSync(raw);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(crc32(raw), 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(nameBytes.length, 28); cen.writeUInt32LE(0, 42);
  const localPart = Buffer.concat([local, nameBytes, data]), cenPart = Buffer.concat([cen, nameBytes]);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cenPart.length, 12); end.writeUInt32LE(localPart.length, 16);
  return new Uint8Array(Buffer.concat([localPart, cenPart, end]));
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const DOC_XML = `<w:document ${W}><w:body><w:p><w:r><w:t>LELONG LIST &amp; NOTES</w:t></w:r></w:p>`
  + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>No 1, Jalan Contoh 3, Taman Rekaan</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t xml:space="preserve">RM 350,000.00</w:t></w:r></w:p></w:tc></w:tr>'
  + '<w:tr><w:tc><w:p><w:r><w:t>Lot 2</w:t></w:r></w:p><w:p><w:r><w:t>Skudai</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>RM 1.2mil</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  + '<w:p><w:r><w:t>Auction</w:t><w:tab/><w:t>18/12/2026</w:t></w:r></w:p></w:body></w:document>';

test('Word text: paragraphs on lines, table cells separated by |, entities decoded', () => {
  assert.equal(documentXmlText(DOC_XML), 'LELONG LIST & NOTES\nNo 1, Jalan Contoh 3, Taman Rekaan | RM 350,000.00\nLot 2 / Skudai | RM 1.2mil\nAuction\t18/12/2026');
});

test('reads a deflated .docx (as Word saves it) and a stored one', async () => {
  assert.match(await readDocxText(deflatedZip('word/document.xml', DOC_XML)), /Taman Rekaan \| RM 350,000\.00/);
  assert.match(await readDocxText(zip({ 'word/document.xml': DOC_XML })), /Lot 2 \/ Skudai/);
  await assert.rejects(readDocxText(new Uint8Array([1, 2, 3])), /not a zip/);
  await assert.rejects(readDocxText(zip({ 'other.xml': 'x' })), /no word\/document\.xml/);
});

test('the written report is a .docx that reads back, with safe links only', async () => {
  const bytes = createDocx().title('Report <A&B>').heading('Part 1').para(['plain ', { text: 'link', link: 'https://example.com/a?b=1&c=2' }, { text: 'bad', link: 'javascript:alert(1)' }])
    .table([['Label', 'Value'], ['Reserve', 'RM 1']], { header: true }).bytes();
  const text = await readDocxText(bytes);
  assert.match(text, /Report <A&B>/);
  assert.match(text, /Reserve \| RM 1/);
  const rels = new TextDecoder().decode(await unzipEntry(bytes, 'word/_rels/document.xml.rels'));
  assert.match(rels, /Target="https:\/\/example\.com\/a\?b=1&amp;c=2" TargetMode="External"/);
  assert.doesNotMatch(rels, /javascript/);
  assert.ok(await unzipEntry(bytes, '[Content_Types].xml'));
});

test('auction date rule: at least 3 days after the analysis date', () => {
  const run = '2026-12-15';
  assert.equal(earliestAuction(run), '2026-12-18');
  assert.deepEqual(auctionCheck('2026-12-18', run), { ok: true, days: 3 });
  assert.equal(auctionCheck('2027-01-05', run).ok, true);
  assert.deepEqual(auctionCheck('2026-12-17', run), { ok: false, reason: 'too_soon', days: 2 });
  assert.deepEqual(auctionCheck('2026-12-15', run), { ok: false, reason: 'too_soon', days: 0 });
  assert.deepEqual(auctionCheck('2026-12-14', run), { ok: false, reason: 'past', days: -1 });
  assert.deepEqual(auctionCheck('', run), { ok: false, reason: 'no_date' });
});

test('ringgit amounts, and the reserve price check against the file text', () => {
  assert.equal(parseRm('RM 350,000.00'), 350000);
  assert.equal(parseRm('RM1.2mil'), 1200000);
  assert.equal(parseRm('450k'), 450000);
  assert.equal(parseRm(275000), 275000);
  assert.equal(parseRm('about three hundred'), 0);
  assert.equal(parseRm(-5), 0);
  const text = 'Reserve: RM 350,000.00 · other RM 1 200 000';
  assert.equal(priceInText(350000, text), true);
  assert.equal(priceInText(1200000, text), true);
  assert.equal(priceInText(35000, text), false, 'a misread figure is caught');
  assert.equal(priceInText(0, text), false);
});

test('market reference: five or more drop the highest and lowest, one to four are averaged, none gives none', () => {
  const l = prices => prices.map(price => ({ price, counted: true }));
  assert.deepEqual(marketReference(l([400000, 420000, 380000, 600000])), { ok: true, n: 4, price: 450000, lowest: 380000, highest: 600000 });
  assert.equal(marketReference(l([400000, 420000, 380000])).price, 400000);
  assert.equal(marketReference(l([400000, 420000])).price, 410000);
  assert.equal(marketReference(l([400000])).price, 400000);
  assert.deepEqual(marketReference([{ price: 400000, counted: false }]), { ok: false, n: 0 });
  assert.equal(marketReference(l([100000, 300000, 310000, 320000, 330000, 900000])).price, 315000, 'six: the middle four');
  // 300k and 900k dropped; (400 + 420 + 440) / 3 = 420k
  assert.deepEqual(marketReference([...l([900000, 400000, 420000, 300000, 440000]), { price: 1, counted: false }]), { ok: true, n: 5, price: 420000, lowest: 300000, highest: 900000 });
  assert.equal(discountPercent(420000, 336000), 20);
  assert.equal(discountPercent(420000, 357000), 15);
  assert.equal(discountPercent(0, 1), null);
  assert.equal(groupFor(20), 'A');
  assert.equal(groupFor(19.99), 'B');
  assert.equal(groupFor(15), 'B');
  assert.equal(groupFor(14.99), 'below');
  assert.equal(groupFor(null), 'insufficient');
  assert.deepEqual(rentEstimate(l([1500, 1800])), { ok: false, n: 2 });
  assert.deepEqual(rentEstimate(l([1500, 1800, 2100])), { ok: true, n: 3, average: 1800, low: 1500, high: 2100 });
});

test('only listings from sites Google Search returned are counted', () => {
  const json = { candidates: [{ groundingMetadata: { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/x', title: 'propertyguru.com.my' } }, { web: { uri: 'https://www.mudah.my/a', title: 'Listing' } }] } }] };
  const hosts = groundedHosts(json);
  assert.deepEqual([...hosts].sort(), ['mudah.my', 'propertyguru.com.my']);
  const out = checkListings([
    { project_or_address: 'A', asking_price_rm: 'RM 400,000', url: 'https://www.propertyguru.com.my/listing/1' },
    { project_or_address: 'B', asking_price_rm: 410000, url: 'https://made-up-site.example/2' },
    { project_or_address: 'C', asking_price_rm: null, url: 'https://www.mudah.my/3' },
    { project_or_address: 'D', asking_price_rm: 420000, url: 'javascript:alert(1)' },
  ], hosts, 'asking_price_rm');
  assert.deepEqual(out.map(x => [x.name, x.counted, x.reason]), [['A', true, ''], ['B', false, 'not_from_search'], ['C', false, 'no_price'], ['D', false, 'no_link']]);
  assert.equal(checkListings([{ asking_price_rm: 1, url: 'https://mudah.my/1' }], new Set(), 'asking_price_rm')[0].counted, false, 'no search sources: nothing counts');
});

test('Gemini answers: JSON in fences, units cleaned, prompts carry the unit and no figures of their own', () => {
  assert.deepEqual(parseJsonAnswer('Here:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(parseJsonAnswer('no json'), null);
  const units = cleanUnits({ units: [{ address: 'No 1, Jalan Contoh', reserve_price_rm: 350000, auction_date: '2026-12-18', built_up_sqft: 1650 }, { address: '', reserve_price_rm: 1 }, { address: 'X', auction_date: '18/12/2026' }] }, 'list.docx');
  assert.equal(units.length, 2);
  assert.equal(units[0].file, 'list.docx');
  assert.equal(units[1].auction_date, '', 'a date not in YYYY-MM-DD is not used');
  assert.match(researchPrompt(units[0]), /No 1, Jalan Contoh[\s\S]*1650 sq ft/);
  assert.match(unitsPrompt('f.docx', 'TEXT'), /never guess/);
});

const unit = { file: 'list.docx', address: 'No 1, Jalan Contoh 3, Taman Rekaan', project: 'Taman Rekaan', type: 'Double Storey Terrace', built_up: 1650, reserve: 336000, reserve_found: true, auction_date: '2026-12-20', auction_time: '10:30 AM', tenure: 'Freehold' };
const SALE = [900000, 400000, 420000, 300000, 440000].map((p, i) => ({ project_or_address: `Taman Rekaan ${i}`, asking_price_rm: p, url: `https://www.propertyguru.com.my/l/${i}`, source_site: 'PropertyGuru' }));
const RENT = [1500, 1800, 2100].map((p, i) => ({ project_or_address: `Taman Rekaan R${i}`, monthly_rent_rm: p, url: `https://www.mudah.my/r/${i}` }));
const grounding = { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/1', title: 'propertyguru.com.my' } }, { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/2', title: 'mudah.my' } }] };

test('one unit researched through Gemini with Google Search: figures worked out here', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: JSON.parse(init.body), headers: init.headers }); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify({ for_sale: SALE, for_rent: RENT, notes: 'ok' }) + '\n```' }] }, groundingMetadata: grounding }] }) }; };
  const r = await researchUnit(unit, 'test-key-not-real-000000', fetchImpl);
  assert.equal(r.ok, true);
  assert.deepEqual(sent[0].body.tools, [{ google_search: {} }]);
  assert.equal(sent[0].headers['x-goog-api-key'], 'test-key-not-real-000000');
  assert.equal(r.market.price, 420000);
  assert.equal(r.discount, 20);
  assert.equal(r.group, 'A');
  assert.equal(r.rent.average, 1800);
  assert.equal(r.sources.length, 2);
});

test('reading units: the reserve price is checked against the file text; quota problems are passed on', async () => {
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ units: [{ address: 'No 1', reserve_price_rm: 350000, auction_date: '2026-12-20' }, { address: 'No 2', reserve_price_rm: 999999, auction_date: '2026-12-20' }] }) }] } }] }) });
  const r = await readUnits({ name: 'a.docx', text: 'No 1 RM350,000.00 · No 2 RM 99,999' }, 'k'.repeat(30), ok);
  assert.deepEqual(r.units.map(u => u.reserve_found), [true, false]);
  const quota = async () => ({ ok: false, status: 429, json: async () => ({ error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } }) });
  const q = await readUnits({ name: 'a.docx', text: 'x' }, 'k'.repeat(30), quota);
  assert.equal(q.ok, false);
  assert.equal(q.kind, 'quota');
});

function sampleRun() {
  const done = { ...unit, id: '0-0', status: 'done', model: 'gemini-test', result: analyseResearch(unit, { for_sale: SALE, for_rent: RENT }, groundedHosts({ candidates: [{ groundingMetadata: grounding }] })) };
  const bUnit = { ...unit, id: '0-1', address: 'No 5, Jalan Contoh', reserve: 357000 };
  const b = { ...bUnit, status: 'done', model: 'gemini-test', result: analyseResearch(bUnit, { for_sale: SALE }, new Set(['propertyguru.com.my'])) };
  const thin = { ...unit, id: '0-2', address: 'No 9, Jalan Sunyi', status: 'done', result: analyseResearch(unit, { for_sale: SALE.slice(0, 3) }, new Set(['propertyguru.com.my'])) };
  const none = { ...unit, id: '0-4', address: 'No 11, Jalan Kosong', status: 'done', result: analyseResearch(unit, { for_sale: [] }, new Set(['propertyguru.com.my'])) };
  const skipped = { ...unit, id: '0-3', address: 'No 7, Jalan Lepas', auction_date: '2026-12-10', status: 'skipped', skip: { reason: 'past', days: -5 }, result: null };
  return { version: LOBANG_VERSION, run_date: '2026-12-15', started_at: '2026-12-15T01:00:00Z', read_model: 'gemini-test', files: [{ name: 'list.docx', units: 5, error: '' }], units: [done, b, thin, none, skipped] };
}

test('the report has the five parts, the groups and the skipped units', async () => {
  const run = cleanRun(JSON.parse(JSON.stringify(sampleRun())));
  const g = sortRun(run);
  assert.deepEqual([g.A.length, g.B.length, g.insufficient.length, g.skipped.length], [2, 1, 1, 1]);
  assert.equal(g.B[0].result.discount, 15);
  const text = await readDocxText(buildReport(run));
  for (const part of ['Part 1: Executive Summary', 'Part 2: Group A', 'Part 3: Group B', 'Part 4: Market Comparison & References', 'Part 5: Remarks']) assert.ok(text.includes(part), part);
  assert.match(text, /Market Reference Price \| RM 420,000/);
  assert.match(text, /Discount Percentage \| 20\.00%/);
  assert.match(text, /Estimated Rental \| RM 1,800 \/ month/);
  assert.match(text, /Estimated Rental \| Unable to Determine/, 'Group B unit has no rental listings');
  assert.match(text, /Highest – excluded/);
  assert.match(text, /3 comparables only – limited data/);
  assert.match(text, /only 3 listings counted, fewer than 5, so none is excluded/);
  assert.match(text, /No 9, Jalan Sunyi \| A \| .*% \| 3/);
  assert.equal(text.match(/Highest – excluded/g).length, 2, 'only the two units with five comparables drop any');
  assert.match(text, /No 11, Jalan Kosong \| RM 336,000 \| .* \| No market reference available/);
  assert.match(text, /No 7, Jalan Lepas \| 10 Dec 2026 \(Thu\) \| Auction date has passed/);
  assert.match(text, /not transacted prices/);
});

test('the stored run is read defensively', () => {
  assert.equal(cleanRun(null), null);
  assert.equal(cleanRun({ version: 99, units: [] }), null);
  const bad = cleanRun({ version: LOBANG_VERSION, run_date: 'x', units: [{ address: 'A', status: 'done', result: 'nope' }, { address: 'B', status: 'weird' }, { status: 'done' }, 5] });
  assert.deepEqual(bad.units.map(u => [u.address, u.status]), [['A', 'pending'], ['B', 'pending']]);
  assert.equal(bad.run_date, '');
  const listing = cleanRun({ version: LOBANG_VERSION, units: [{ address: 'A', status: 'done', result: { comparables: [{ url: 'javascript:x', price: 1 }] } }] }).units[0].result.comparables[0];
  assert.equal(listing.url, '');
  const mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
  const store = createLobangStore(storage, 'bd-starter.v1@/test/');
  assert.equal(store.save(sampleRun()), true);
  assert.deepEqual([...mem.keys()], ['bd-starter.v1@/test/.lobang']);
  assert.equal(store.read().units.length, 5);
  store.clear();
  assert.equal(store.read(), null);
});

test('market search: little thinking, Flash-Lite when Flash is too slow, and clear refusals', async () => {
  const unit = { address: 'A', type: 'Terrace', reserve: 300000 };
  const K = 'k'.repeat(30);
  const bad = (status, code, message) => ({ ok: false, status, json: async () => ({ error: { status: code, message } }) });
  const good = { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"for_sale":[],"for_rent":[]}' }] } }] }) };
  const lite = url => url.includes('flash-lite');
  const sent = [];
  const slowFlash = (url, init) => { sent.push(JSON.parse(init.body)); return lite(url) ? Promise.resolve(good) : new Promise((_, no) => init.signal.addEventListener('abort', () => no(Object.assign(new Error('x'), { name: 'AbortError' })))); };
  assert.equal((await researchUnit(unit, K, slowFlash, 20)).ok, true);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].generationConfig.thinkingConfig.thinkingLevel, 'low');
  assert.equal((await researchUnit(unit, K, async () => bad(429, 'RESOURCE_EXHAUSTED', 'quota'))).kind, 'search_quota');
  let n = 0;
  assert.equal((await researchUnit(unit, K, async () => { n++; return bad(402, 'FAILED_PRECONDITION', 'no credit'); })).kind, 'search_quota');
  assert.equal(n, 1, 'an empty balance is not asked again');
  const noLevel = async (url, init) => (JSON.parse(init.body).generationConfig ? bad(400, 'INVALID_ARGUMENT', 'Unknown name thinkingLevel') : good);
  assert.equal((await researchUnit(unit, K, noLevel)).ok, true);
});

test('built-up area: the file\'s own words win, and an impossible size is flagged and not searched with', () => {
  assert.equal(parseArea('2,088.9 sq ft'), 2088.9);
  assert.equal(parseArea('2,089 sq. ft.'), 2089);
  assert.equal(parseArea('194.07 sq. metres (2,088.9 sq ft)'), 2088.9);
  assert.equal(Math.round(parseArea('194.07 square metres')), 2089);
  assert.equal(parseArea('Lot 20889'), 0);
  assert.deepEqual(areaFromFile('2,088.9 sq ft', 20889, 'Built-up:  2,088.9  sq ft'), { built_up: 2088.9, check: false });
  assert.deepEqual(areaFromFile('2,088.9 sq ft', 20889, 'other text'), { built_up: 20889, check: true });
  const u = { address: 'A', type: '2 Storey Terrace House', built_up: 20889 };
  assert.equal(areaLooksWrong(u), true);
  assert.doesNotMatch(researchPrompt(u), /20889/);
  assert.equal(areaLooksWrong({ ...u, built_up: 2089 }), false);
  assert.match(researchPrompt({ ...u, built_up: 2089 }), /2089 sq ft/);
  assert.equal(areaLooksWrong({ type: 'Bungalow', built_up: 9000 }), false);
});

test('like with like: intermediate units are never compared with corner lots, nor the other way round', () => {
  assert.deepEqual(['Corner lot', 'End Lot', 'Lot Tengah', 'INTERMEDIATE', 'Double storey', 'Weekend villa', 'International Park'].map(lotOf), ['corner', 'end', 'intermediate', 'intermediate', '', '', '']);
  const terrace = { address: 'A', type: '2 Storey Terrace House', reserve: 262440 };
  assert.deepEqual(compareLot(terrace), { lot: 'intermediate', assumed: true });
  assert.deepEqual(compareLot({ ...terrace, lot: 'corner' }), { lot: 'corner', assumed: false });
  assert.equal(compareLot({ type: 'Apartment', lot: 'corner' }), null);
  const ad = (name, price, lot_type = '') => ({ project_or_address: name, asking_price_rm: price, lot_type, url: 'https://mudah.my/' + price });
  const answer = { for_sale: [ad('Plain', 370000), ad('Inter', 400000, 'intermediate'), ad('Corner lot house', 475000, 'intermediate'), ad('House', 568000, 'corner'), ad('House', 550000, 'end lot')] };
  const hosts = new Set(['mudah.my']);
  const mid = analyseResearch(terrace, answer, hosts);
  assert.deepEqual(mid.comparables.map(l => l.reason), ['', '', 'lot_differs', 'lot_differs', '']);
  assert.equal(mid.market.price, 440000, 'the end lot counts, the corner lots do not');
  assert.deepEqual(analyseResearch({ ...terrace, lot: 'end' }, answer, hosts).market, mid.market);
  const corner = analyseResearch({ ...terrace, lot: 'corner' }, answer, hosts);
  assert.deepEqual(corner.comparables.map(l => l.reason), ['lot_unknown', 'lot_differs', '', '', 'lot_differs']);
  assert.equal(corner.market.price, 521500);
  assert.equal(analyseResearch({ ...terrace, type: 'Apartment' }, answer, hosts).market.n, 5);
  assert.match(researchPrompt(terrace), /only intermediate and end lot properties for sale, not corner lots/);
  assert.match(researchPrompt({ ...terrace, lot: 'corner' }), /subject is a corner lot, so list only corner lot/);
  assert.doesNotMatch(researchPrompt({ ...terrace, type: 'Apartment' }), /like with like|undefined|null,\n|false/);
});
