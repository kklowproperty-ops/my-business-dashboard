// Get Lobang: upload one or more Word (.docx) auction listing files; Gemini (with the viewer's
// own key) reads the units out of them and, for each unit whose auction is far enough ahead,
// searches Google for comparable listings for sale and for rent. The dashboard works out the
// market reference price, discount, group and rent (lobang/analysis.js) and writes a Word
// report (lobang/report.js). The latest run is kept in this browser (lobang/store.js).
// Nothing is sent until the viewer presses "Start analysis".

import { h, t, add, toast } from '../dom.js';
import { pageHead } from '../components.js';
import { view } from '../view-state.js';
import { rerender } from '../router.js';
import { readDocxText } from '../../lobang/docx.js';
import { readUnits, researchUnit } from '../../lobang/research.js';
import { compareLot, sameLotGroup, LOTS, areaLooksWrong, parseRm, auctionCheck, earliestAuction, formatRm, hostOf, MIN_DAYS_AHEAD, TRIM_FROM, GROUP_A, GROUP_B } from '../../lobang/analysis.js';
import { buildReport, sortRun, pct } from '../../lobang/report.js';
import { formatDate } from '../../core/dates.js';
import { LOBANG_VERSION } from '../../lobang/store.js';
import { localNow } from '../../crm/model.js';
import { tr, tl } from '../../i18n/i18n.js';
import { looksLikeKey } from '../../briefs/gemini.js';

// No key yet: paste it here (the same key and storage as AI analysis, which needs an
// open Excel before it shows its own key field).
function keyCard() {
  const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', class: 'key-input', 'aria-label': tr('Gemini API key'), placeholder: tr('Paste your Gemini API key') });
  const status = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
  const save = () => {
    const value = input.value.trim();
    if (!looksLikeKey(value)) { status.textContent = tr('That does not look like an API key. Copy the whole key from AI Studio and paste it here.'); return; }
    if (!view.store.setGeminiKey(value)) { status.textContent = tr('This browser does not allow saving, so the key cannot be kept here.'); return; }
    rerender();
  };
  return h('div', { class: 'card' },
    t('p', tr('Get Lobang uses your own free Gemini key, the same one as AI analysis.')),
    h('ol', { class: 'small ink2' },
      t('li', tr('Open aistudio.google.com/apikey and sign in with a Google account.')),
      t('li', tr('Copy your key (if there is none, press Create API key).')),
      t('li', tr('Paste it here and press "Save key".'))),
    h('div', { class: 'row' }, input, h('button', { type: 'button', class: 'btn primary', onclick: save }, tl('Save key'))),
    status,
    t('p', tr('The key is kept only in this browser and is sent only to Google, with your own requests. Treat it like a password: never put it in GitHub (not even as a repository variable) and never share a screenshot of it.'), 'small muted'));
}

// This visit only: the files chosen, what is running, a problem to show.
const ui = { files: [], busy: '', stop: false, problem: '', run: null };

const STOP_KINDS = ['key', 'region', 'quota', 'search_quota'];
const PROBLEM_TEXT = {
  key: () => tr('Google did not accept this key. Copy the whole key again from AI Studio, then delete the saved key on the AI analysis page and paste the new one.'),
  region: () => tr('Google says the Gemini API is not available where you are.'),
  search_quota: () => tr('Google refused the market search. It needs a paid Gemini plan with money left in it: check the balance at aistudio.google.com/billing. After paying, wait about 10 minutes. The work done so far is kept: press "Continue" again then.'),
  quota: () => tr('Your free Gemini quota is used up for now. The work done so far is kept: press "Continue" later.'),
  busy: () => tr('Gemini is busy right now. Try again in a minute.'),
  model: () => tr('Google could not find a Gemini model for this key. Try again later.'),
  blocked: () => tr('Gemini returned no answer for this request.'),
  format: () => tr('Gemini\'s answer was not in the expected shape.'),
  network: () => tr('Could not reach Google. Check your internet connection.'),
  timeout: () => tr('Gemini took too long to answer.'),
  slow: () => tr('Gemini took too long for two properties in a row, so the search was stopped to save your credit. Press "Continue" later.'),
  other: () => tr('Gemini could not answer this time.'),
};
const problemText = p => `${(PROBLEM_TEXT[p.kind] || PROBLEM_TEXT.other)()}${p.detail && p.kind !== 'timeout' ? ` (${p.detail})` : ''}`;
const SKIP_LABEL = { past: () => tr('Auction date has passed'), too_soon: () => tr('Less than {0} days away', MIN_DAYS_AHEAD), no_date: () => tr('No auction date found') };
const GROUP_LABEL = { A: () => tr('Group A'), B: () => tr('Group B'), below: () => tr('Below {0}%', GROUP_B), insufficient: () => tr('No market reference') };

const fmt = iso => (iso ? formatDate(iso) : '');
const rentView = r => tr('{0} a month (average of {1} rental listings, {2} – {3})', formatRm(r.average), r.n, formatRm(r.low), formatRm(r.high));
const currentRun = () => ui.run || view.lobang.read();

function save(run) {
  ui.run = run;
  if (!view.lobang.save(run)) ui.problem = tr('This browser could not save the result (storage full or blocked). Download the Word report before closing the page.');
}

export function renderLobang() {
  const root = h('div', {}, pageHead('Get Lobang'));
  add(root, h('div', { class: 'banner info' },
    t('p', tr('Upload the auction listing Word files. For every property whose auction is at least {0} days away, Gemini searches Google for comparable properties for sale and for rent. The dashboard then works out the market reference price (average asking price; with {1} or more comparables the highest and the lowest are left out first), the discount and the group, and writes a Word report for you to check.', MIN_DAYS_AHEAD, TRIM_FROM))));
  const key = view.store.geminiKey();
  if (!key) {
    add(root, keyCard());
    return root;
  }
  add(root, uploadCard(key));
  if (ui.problem) add(root, h('div', { class: 'banner warning', role: 'alert' }, ui.problem));
  if (ui.busy) add(root, h('div', { class: 'card' }, h('p', { role: 'status' }, ui.busy),
    h('button', { class: 'btn', disabled: ui.stop, onclick: () => { ui.stop = true; rerender(); } }, ui.stop ? tl('Stopping…') : tl('Stop'))));
  const run = currentRun();
  ui.run = run;
  if (run) add(root, resultView(run, key));
  return root;
}

function uploadCard(key) {
  const today = localNow().date;
  const input = h('input', { type: 'file', accept: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document', multiple: true, disabled: !!ui.busy, 'aria-label': tr('Word files'), onchange: e => chooseFiles(e.target.files) });
  return h('div', { class: 'card' },
    t('h3', tr('1. Upload the listing files')),
    h('div', { class: 'row' }, input),
    ui.files.length ? h('ul', { class: 'small' }, ...ui.files.map(f => t('li', f.error ? tr('{0}: could not be read ({1})', f.name, f.error) : tr('{0}: {1} characters of text', f.name, f.text.length.toLocaleString())))) : null,
    t('p', tr('Analysis date: {0}. Only auctions on or after {1} are analysed.', fmt(today), fmt(earliestAuction(today))), 'small'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', disabled: !!ui.busy || !ui.files.some(f => !f.error), onclick: () => start(key) }, tl('Start analysis'))),
    t('p', tr('The text of the Word files and each property\'s address and details are sent to Google\'s Gemini with your key; on the free plan Google may use what is sent to improve its products. Every property searched is one Gemini request, so a long list can use up the free daily quota: the work done is kept and you can continue later.'), 'small muted'));
}

async function chooseFiles(list) {
  ui.files = []; ui.problem = '';
  for (const file of [...(list || [])].slice(0, 20)) {
    try {
      if (!/\.docx$/i.test(file.name)) throw new Error(tr('not a .docx file'));
      const text = await readDocxText(new Uint8Array(await file.arrayBuffer()));
      if (!text.trim()) throw new Error(tr('no text found'));
      ui.files.push({ name: file.name, text });
    } catch (e) { ui.files.push({ name: file.name, text: '', error: e.message }); }
  }
  rerender();
}

async function start(key) {
  const runDate = localNow().date;
  const run = { version: LOBANG_VERSION, run_date: runDate, started_at: new Date().toISOString(), read_model: '', files: [], units: [] };
  ui.stop = false; ui.problem = ''; ui.run = run;
  const files = ui.files.filter(f => !f.error);
  for (const [i, f] of files.entries()) {
    if (ui.stop) break;
    ui.busy = tr('Reading the properties in {0} ({1} of {2})…', f.name, i + 1, files.length); rerender();
    const reply = await readUnits(f, key);
    if (!reply.ok) {
      run.files.push({ name: f.name, units: 0, error: reply.kind });
      ui.problem = `${f.name}: ${problemText(reply)}`;
      if (STOP_KINDS.includes(reply.kind)) break;
      continue;
    }
    run.read_model = reply.model;
    run.files.push({ name: f.name, units: reply.units.length, error: '' });
    reply.units.forEach((u, j) => {
      const check = auctionCheck(u.auction_date, runDate);
      run.units.push({ ...u, id: `${i}-${j}`, status: check.ok ? 'pending' : 'skipped', skip: check.ok ? null : { reason: check.reason, days: check.days ?? 0 }, result: null, model: '', error: null });
    });
  }
  save(run);
  await research(key);
}

async function research(key) {
  const run = currentRun();
  ui.run = run; ui.stop = false;
  const todo = run.units.filter(u => u.status === 'pending' || u.status === 'failed');
  let slow = 0; // too slow in a row: every try may cost money
  for (const [i, u] of todo.entries()) {
    if (ui.stop) break;
    ui.busy = tr('Searching the market for {0} of {1}: {2}', i + 1, todo.length, u.address); ui.problem = ''; rerender();
    const reply = await researchUnit(u, key);
    if (reply.ok) {
      const { ok, model, ...result } = reply;
      Object.assign(u, { status: 'done', result, model, error: null });
    } else {
      Object.assign(u, { status: 'failed', error: { kind: reply.kind, detail: String(reply.detail || '').slice(0, 300) } });
      ui.problem = problemText(reply);
      if (STOP_KINDS.includes(reply.kind)) { save(run); break; }
    }
    save(run);
    slow = reply.kind === 'timeout' ? slow + 1 : 0;
    if (slow === 2) { ui.problem = problemText({ kind: 'slow' }); break; }
  }
  ui.busy = ''; ui.stop = false;
  rerender();
}

function download(run) {
  const bytes = buildReport(run);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
  const a = h('a', { href: url, download: `Get-Lobang-${run.run_date}.docx`, hidden: true });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function clearRun() {
  if (!confirm(tr('Clear this result from this browser? Download the Word report first if you need it.'))) return;
  view.lobang.clear(); ui.run = null; ui.problem = ''; rerender();
}

const link = l => (hostOf(l.url) ? h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.source || hostOf(l.url)) : t('span', l.source || '—'));

function resultView(run, key) {
  const g = sortRun(run);
  const card = h('div', { class: 'card' }, t('h3', tr('2. Result')),
    t('p', tr('Analysis date {0} · Files: {1}', fmt(run.run_date), run.files.map(f => f.name).join(', ')), 'small muted'));
  const tiles = [
    [tr('Properties in the files'), g.total], [tr('Not analysed (auction date)'), g.skipped.length], [tr('Group A ({0}% or more)', GROUP_A), g.A.length],
    [tr('Group B ({0}% to below {1}%)', GROUP_B, GROUP_A), g.B.length], [tr('Below {0}%', GROUP_B), g.below.length], [tr('No market reference'), g.insufficient.length],
  ];
  if (g.open.length) tiles.push([tr('Not finished'), g.open.length]);
  add(card, h('div', { class: 'tiles' }, ...tiles.map(([l, v]) => h('div', { class: 'tile' }, t('div', l, 'label'), t('div', String(v), 'value')))));
  add(card, h('div', { class: 'row' },
    h('button', { class: 'btn primary', disabled: !!ui.busy || !run.units.length, onclick: () => download(run) }, tl('Download Word report')),
    g.open.length ? h('button', { class: 'btn', disabled: !!ui.busy, onclick: () => { ui.problem = ''; research(key); } }, tl('Continue')) : null,
    h('button', { class: 'btn ghost', disabled: !!ui.busy, onclick: clearRun }, tl('Clear this result'))));
  const failedFiles = run.files.filter(f => f.error);
  if (failedFiles.length) add(card, t('p', tr('Files Gemini could not read: {0}', failedFiles.map(f => f.name).join(', ')), 'small'));

  const section = (title, units, open = false) => units.length ? h('details', { class: 'lobang-group', open }, h('summary', {}, `${title} (${units.length})`), ...units.map(unitView)) : null;
  add(card, section(tr('Group A ({0}% or more)', GROUP_A), g.A, true), section(tr('Group B ({0}% to below {1}%)', GROUP_B, GROUP_A), g.B, true),
    section(tr('Below {0}%', GROUP_B), g.below), section(tr('No market reference (no comparable found)'), g.insufficient),
    section(tr('Not finished'), g.open), skippedView(g.skipped));
  return card;
}

// The viewer's own built-up area and lot position. The comparables were searched with the old
// details, so the unit goes back to "not finished" and "Continue" searches it again.
const LOT_NAME = { intermediate: () => tr('Intermediate lot'), corner: () => tr('Corner lot'), end: () => tr('End lot') };
function detailsEditor(u, wrong) {
  const before = u.built_up ? String(u.built_up) : '';
  const input = h('input', { type: 'text', inputmode: 'decimal', value: before, disabled: !!ui.busy, 'aria-label': tr('Built-up area in sq ft') });
  const c = compareLot(u);
  const lot = c ? h('select', { disabled: !!ui.busy, 'aria-label': tr('Lot position') }, ...LOTS.map(l => h('option', { value: l, selected: l === c.lot }, LOT_NAME[l]()))) : null;
  const status = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
  const apply = () => {
    const changes = {};
    if (input.value.trim() !== before) {
      const n = parseRm(input.value);
      if (!(n >= 150 && n <= 1_000_000)) { status.textContent = tr('Type the area as a number in sq ft, for example 2089.'); return; }
      Object.assign(changes, { built_up: n, built_up_edited: true, built_up_check: false });
    }
    if (lot && (c.assumed || lot.value !== c.lot)) Object.assign(changes, { lot: lot.value, lot_edited: true });
    if (!Object.keys(changes).length) { status.textContent = tr('Nothing was changed.'); return; }
    // A position compared the same way as before (end and intermediate) leaves a finished result as it is.
    const again = changes.built_up || (lot && !sameLotGroup(lot.value, c.lot));
    Object.assign(u, changes, again ? { status: 'pending', result: null, model: '', error: null } : {});
    ui.problem = '';
    save(ui.run); rerender();
    toast(again ? tr('Saved. Press "Continue" to search this property with the new details.') : tr('Saved.'));
  };
  return h('details', { class: 'small', open: wrong || u.built_up_check }, h('summary', {}, tr('Correct the area or lot position')),
    h('div', { class: 'row' }, input, t('span', 'sq ft'), lot, h('button', { type: 'button', class: 'btn', disabled: !!ui.busy, onclick: apply }, tl('Save details'))), status);
}

function lotView(u) {
  const c = compareLot(u);
  if (!c) return '';
  return `${LOT_NAME[c.lot]()}${c.assumed ? ` ${tr('(not stated in the file, taken as intermediate: please check)')}` : u.lot_edited ? ` ${tr('(set by you)')}` : ''}`;
}
const countedText = l => (l.counted ? tr('Yes') : l.reason === 'lot_differs' ? tr('No: different lot position') : l.reason === 'lot_unknown' ? tr('No: lot position not stated') : tr('No'));

const areaNote = (u, wrong) => (u.built_up_edited ? tr('(area corrected by you)')
  : wrong ? tr('(this area looks wrong for this type of property: please check the file)')
    : u.built_up_check ? tr('(area not found word-for-word in the file: please check)') : '');

function unitView(u) {
  const wrong = areaLooksWrong(u);
  const r = u.result;
  const head = h('div', { class: 'lobang-unit-head' }, t('b', u.address),
    r ? h('span', { class: 'badge' }, `${GROUP_LABEL[r.group]()}${r.market.ok ? ` · ${pct(r.discount)}` : ''}${r.market.ok && r.market.n < TRIM_FROM ? ` · ${tr('limited data')}` : ''}`) : u.error ? t('span', problemText(u.error), 'small') : null);
  const facts = h('dl', { class: 'kv small' },
    t('dt', tr('Auction')), t('dd', `${fmt(u.auction_date)} ${u.auction_time}`.trim()),
    t('dt', tr('Reserve price')), t('dd', `${formatRm(u.reserve)}${u.reserve_found ? '' : ` ${tr('(not found word-for-word in the file: please check)')}`}`),
    t('dt', tr('Type / built-up / tenure')), t('dd', [[u.type, u.built_up ? `${Math.round(u.built_up).toLocaleString('en-MY')} sq ft` : '', u.tenure].filter(Boolean).join(' · ') || '—', areaNote(u, wrong)].filter(Boolean).join(' ')),
    ...(compareLot(u) ? [t('dt', tr('Lot position')), t('dd', lotView(u))] : []),
    ...(r ? [t('dt', tr('Market reference price')), t('dd', !r.market.ok ? tr('No reference available') : r.market.n >= TRIM_FROM ? tr('{0} (from {1} comparables)', formatRm(r.market.price), r.market.n) : tr('{0} (only {1} comparable(s): limited data, please check)', formatRm(r.market.price), r.market.n)),
      t('dt', tr('Estimated rental')), t('dd', r.rent.ok ? rentView(r.rent) : tr('Unable to Determine'))] : []));
  const listings = r && (r.comparables.length || r.rentals.length) ? h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, t('th', tr('Listing')), t('th', tr('Built-up')), t('th', tr('Price')), t('th', tr('Source')), t('th', tr('Counted')))),
    h('tbody', {}, ...[...r.comparables.map(l => [l, tr('For sale')]), ...r.rentals.map(l => [l, tr('For rent')])].map(([l, kind]) => h('tr', {},
      t('td', `${kind}: ${l.name || '—'}${l.lot ? ` · ${LOT_NAME[l.lot]()}` : ''}`), t('td', l.built_up ? `${Math.round(l.built_up).toLocaleString('en-MY')} sq ft` : '—', 'num'), t('td', formatRm(l.price), 'num'), h('td', {}, link(l)), t('td', countedText(l))))))) : null;
  return h('div', { class: 'lobang-unit' }, head, facts, detailsEditor(u, wrong), listings, r?.notes ? t('p', tr('Gemini\'s note: {0}', r.notes), 'small muted') : null);
}

function skippedView(units) {
  if (!units.length) return null;
  return h('details', { class: 'lobang-group' }, h('summary', {}, `${tr('Not analysed because of the auction date')} (${units.length})`),
    h('ul', { class: 'small' }, ...units.map(u => t('li', `${u.address} — ${fmt(u.auction_date) || u.auction_date_text || '—'} — ${(SKIP_LABEL[u.skip?.reason] || SKIP_LABEL.no_date)()}`))));
}
