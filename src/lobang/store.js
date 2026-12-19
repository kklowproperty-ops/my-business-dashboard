// Get Lobang's latest analysis in this browser: one key, `<PREFIX>.lobang`, so a reload or
// a quota pause does not lose the work. Stored data is untrusted: read() keeps only the
// expected shape. "Clear this result" on the page removes it.

import { lotOf } from './analysis.js';
import { PREFIX } from '../storage/local-state.js';

export const LOBANG_VERSION = 1;
const STATUSES = ['pending', 'skipped', 'done', 'failed'];

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function cleanListing(l) {
  if (!isObj(l)) return null;
  return { name: str(l.name, 300), type: str(l.type, 80), lot: lotOf(str(l.lot, 20)), built_up: num(l.built_up), rooms: str(l.rooms, 40), furnishing: str(l.furnishing, 60), price: num(l.price), source: str(l.source, 80), url: /^https?:\/\//i.test(str(l.url, 600)) ? str(l.url, 600) : '', host: str(l.host, 120), counted: l.counted === true, reason: str(l.reason, 40) };
}

function cleanResult(r) {
  if (!isObj(r)) return null;
  const m = isObj(r.market) ? r.market : {}, rent = isObj(r.rent) ? r.rent : {};
  return {
    comparables: (Array.isArray(r.comparables) ? r.comparables : []).map(cleanListing).filter(Boolean).slice(0, 30),
    rentals: (Array.isArray(r.rentals) ? r.rentals : []).map(cleanListing).filter(Boolean).slice(0, 30),
    market: { ok: m.ok === true, n: num(m.n), price: num(m.price), lowest: num(m.lowest), highest: num(m.highest) },
    discount: typeof r.discount === 'number' && Number.isFinite(r.discount) ? r.discount : null,
    group: ['A', 'B', 'below', 'insufficient'].includes(r.group) ? r.group : 'insufficient',
    rent: { ok: rent.ok === true, n: num(rent.n), average: num(rent.average), low: num(rent.low), high: num(rent.high) },
    notes: str(r.notes, 600),
    sources: (Array.isArray(r.sources) ? r.sources : []).filter(isObj).map(s => ({ title: str(s.title, 120), uri: /^https:\/\//.test(str(s.uri, 800)) ? str(s.uri, 800) : '' })).filter(s => s.uri).slice(0, 12),
  };
}

export function cleanRun(raw) {
  if (!isObj(raw) || raw.version !== LOBANG_VERSION || !Array.isArray(raw.units)) return null;
  const units = raw.units.filter(isObj).slice(0, 600).map(u => {
    const status = STATUSES.includes(u.status) ? u.status : 'pending';
    const result = status === 'done' ? cleanResult(u.result) : null;
    return {
      id: str(u.id, 40), file: str(u.file, 200), address: str(u.address, 400), project: str(u.project, 120), area: str(u.area, 120), type: str(u.type, 120), lot: lotOf(str(u.lot, 20)) || lotOf(str(u.type, 120)), lot_edited: u.lot_edited === true,
      built_up: num(u.built_up), built_up_text: str(u.built_up_text, 120), built_up_check: u.built_up_check === true, built_up_edited: u.built_up_edited === true, land_area: str(u.land_area, 80), rooms: str(u.rooms, 40), reserve: num(u.reserve), reserve_found: u.reserve_found === true,
      auction_date: str(u.auction_date, 10), auction_date_text: str(u.auction_date_text, 80), auction_time: str(u.auction_time, 40), tenure: str(u.tenure, 60), title_type: str(u.title_type, 80),
      status: status === 'done' && !result ? 'pending' : status,
      skip: isObj(u.skip) ? { reason: str(u.skip.reason, 20), days: num(u.skip.days) } : null,
      result, model: str(u.model, 80),
      error: isObj(u.error) ? { kind: str(u.error.kind, 20), detail: str(u.error.detail, 300) } : null,
    };
  }).filter(u => u.address);
  return {
    version: LOBANG_VERSION,
    run_date: /^\d{4}-\d{2}-\d{2}$/.test(str(raw.run_date, 10)) ? raw.run_date : '',
    started_at: str(raw.started_at, 40),
    read_model: str(raw.read_model, 80),
    files: (Array.isArray(raw.files) ? raw.files : []).filter(isObj).slice(0, 50).map(f => ({ name: str(f.name, 200), units: num(f.units), error: str(f.error, 300) })),
    units,
  };
}

export function createLobangStore(storage, prefix = PREFIX) {
  const key = `${prefix}.lobang`;
  return {
    read() { try { return cleanRun(JSON.parse(storage.getItem(key) || 'null')); } catch { return null; } },
    // false when the browser refuses (storage full or blocked).
    save(run) { try { storage.setItem(key, JSON.stringify(run)); return true; } catch { return false; } },
    clear() { try { storage.removeItem(key); return true; } catch { return false; } },
  };
}
