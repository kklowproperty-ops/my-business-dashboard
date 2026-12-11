// CRM records and the pure logic around them: contacts, groups, service records and
// appointments; reading a contacts export (Google CSV or a phone's .vcf); matching an
// import with what is already there. No DOM, no storage, no network (tests run it as it is).
//
// Unlike the Excel figures, appointments are about now: "today" comes from the device's
// clock (localNow), not from the workbook's reporting date.

import { parseCsv } from '../core/csv.js';
import { addDays, isIsoDate } from '../core/dates.js';

export const CRM_VERSION = 1;
export const OTHERS = 'others';
// A stored group name of '' means the built-in name in the current language; a renamed or
// added group keeps its own.
export const DEFAULT_GROUPS = Object.freeze([
  ['customer', 'Customer'], ['potential', 'Potential customer'], ['agent', 'Agent'],
  ['contractor', 'Contractor'], ['iqi', 'IQI'], [OTHERS, 'Others'],
]);
// Groups made the first time a name rule needs them: [id, name, other names it may already have].
export const RULE_GROUPS = Object.freeze([
  ['auction', 'Auction potential customer', '拍卖潜在顾客'], ['wtb', 'WTB'], ['wtr', 'WTR'], ['wtl', 'WTL'], ['wts', 'WTS'],
  ['mortgage', 'Mortgage'], ['management', 'Management'],
]);
const BUILT_IN = [...DEFAULT_GROUPS, ...RULE_GROUPS];
export const builtInName = id => BUILT_IN.find(g => g[0] === id)?.[1] || '';
// "The name contains this word → this group". The first rule that fits wins.
export const DEFAULT_RULES = Object.freeze([
  ...['KK0', 'KK1', 'KK2', 'KK3', 'KK4', 'KK5'].map(word => ({ word, group: 'auction' })),
  ...[['WTB', 'wtb'], ['WTR', 'wtr'], ['WTL', 'wtl'], ['WTS', 'wts'], ['Mortgage', 'mortgage'], ['Agent', 'agent'], ['IQI', 'iqi'], ['Management', 'management']].map(([word, group]) => ({ word, group })),
]);
export const RECORD_KINDS = ['WhatsApp', 'Call', 'Meeting', 'Viewing', 'Auction', 'Other'];
export const REMIND_DAYS = [0, 1, 2, 3, 7];

export const newId = prefix => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const pad = n => String(n).padStart(2, '0');
export function localNow(d = new Date()) {
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

// ---- stored data is untrusted: every field is checked when read ----
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const line = (v, max) => text(v, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
const texts = (v, max, keep) => (Array.isArray(v) ? [...new Set(v.map(x => line(x, max)).filter(Boolean))].slice(0, keep) : []);
const isId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(v);
export const isTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

export function blankCrm() {
  return { version: CRM_VERSION, groups: DEFAULT_GROUPS.map(([id]) => ({ id, name: '' })), contacts: [], records: [], appointments: [], client_id: '', rules: DEFAULT_RULES.map(r => ({ ...r })), daily: { on: false, account: '', tried: '', done: '' }, removed: [] };
}

function cleanContact(c, groupIds) {
  if (!c || typeof c !== 'object' || !isId(c.id)) return null;
  const phones = texts(c.phones, 40, 10);
  const name = line(c.name, 120) || phones[0] || line(c.email, 120);
  if (!name) return null;
  const known = groupIds.has(c.group);
  return {
    id: c.id, name, phones, email: line(c.email, 120), company: line(c.company, 120), labels: texts(c.labels, 60, 20),
    group: known ? c.group : OTHERS, sorted: known && c.sorted === true, note: text(c.note, 2000), google_id: line(c.google_id, 100),
    created_at: text(c.created_at, 40), updated_at: text(c.updated_at, 40),
  };
}
function cleanRecord(r) {
  if (!r || typeof r !== 'object' || !isId(r.id) || !isId(r.contact_id) || !isIsoDate(r.date)) return null;
  return {
    id: r.id, contact_id: r.contact_id, date: r.date, time: isTime(r.time) ? r.time : '', kind: RECORD_KINDS.includes(r.kind) ? r.kind : 'Other',
    text: text(r.text, 5000), created_at: text(r.created_at, 40), updated_at: text(r.updated_at, 40),
  };
}
function cleanAppointment(a) {
  if (!a || typeof a !== 'object' || !isId(a.id) || !isId(a.contact_id) || !isIsoDate(a.date)) return null;
  return {
    id: a.id, contact_id: a.contact_id, record_id: isId(a.record_id) ? a.record_id : '', title: line(a.title, 200), date: a.date,
    time: isTime(a.time) ? a.time : '', place: line(a.place, 200), remind_days: REMIND_DAYS.includes(a.remind_days) ? a.remind_days : 0, done: a.done === true,
    google_task_id: line(a.google_task_id, 200), needs_sync: a.needs_sync === true, created_at: text(a.created_at, 40), updated_at: text(a.updated_at, 40),
  };
}
const uniqueById = list => [...new Map(list.filter(Boolean).map(x => [x.id, x])).values()];

// Google's "OAuth client ID" names this site to Google. It is public, not a password.
export const isClientId = v => typeof v === 'string' && /^\d{5,30}-[a-z0-9]{10,60}\.apps\.googleusercontent\.com$/.test(v);

export const isEmail = v => typeof v === 'string' && v.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export function cleanCrm(raw) {
  const out = blankCrm();
  if (!raw || typeof raw !== 'object' || raw.version !== CRM_VERSION) return out;
  const groups = uniqueById((Array.isArray(raw.groups) ? raw.groups : []).map(g => {
    if (!isId(g?.id)) return null;
    const name = line(g.name, 40);
    return name || builtInName(g.id) ? { id: g.id, name } : null;
  })).slice(0, 50);
  if (groups.length) out.groups = groups;
  if (!out.groups.some(g => g.id === OTHERS)) out.groups.push({ id: OTHERS, name: '' });
  const ids = new Set(out.groups.map(g => g.id));
  const list = k => (Array.isArray(raw[k]) ? raw[k] : []);
  out.contacts = uniqueById(list('contacts').map(c => cleanContact(c, ids)));
  const people = new Set(out.contacts.map(c => c.id));
  out.records = uniqueById(list('records').map(cleanRecord)).filter(r => people.has(r.contact_id));
  out.appointments = uniqueById(list('appointments').map(cleanAppointment)).filter(a => people.has(a.contact_id));
  out.client_id = isClientId(raw.client_id) ? raw.client_id : '';
  // Daily import from Google on this device: the last day it was tried and the last day it worked.
  const d = raw.daily || {}, day = v => (isIsoDate(v) ? v : '');
  out.daily = { on: d.on === true, account: isEmail(d.account) ? d.account : '', tried: day(d.tried), done: day(d.done) };
  out.removed = texts(raw.removed, 300, 5000);
  if (Array.isArray(raw.rules)) {
    out.rules = raw.rules.map(r => ({ word: line(r?.word, 40), group: r?.group })).filter(r => r.word && (ids.has(r.group) || builtInName(r.group))).slice(0, 100);
  }
  return out;
}

// ---- phones ----
// Digits with the country code, for matching and WhatsApp. A number starting with 0 is Malaysian.
export function phoneKey(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = `6${d}`;
  return d.length >= 7 ? d : '';
}

// ---- name rules ----
const plainName = v => String(v || '').normalize('NFKC').toLowerCase();
const LATIN = /[a-z]/;
// Capitals do not matter. A word in the middle of another word does not count ("Fariqi" is not IQI).
export function nameHas(name, word) {
  const n = plainName(name), w = plainName(word).trim();
  for (let i = w ? n.indexOf(w) : -1; i >= 0; i = n.indexOf(w, i + 1)) if (!i || !LATIN.test(w[0]) || !LATIN.test(n[i - 1])) return true;
  return false;
}
const rulesFor = (name, rules) => rules.filter(r => nameHas(name, r.word));

// The rule's group: the same id, a group of that name made by hand, or a new one before Others.
function ruleGroup(groups, id) {
  if (groups.some(g => g.id === id)) return { groups, id };
  const names = (BUILT_IN.find(g => g[0] === id) || []).slice(1).map(plainName);
  const same = groups.find(g => g.name && names.includes(plainName(g.name)));
  if (same) return { groups, id: same.id };
  const others = g => g.id === OTHERS;
  return { groups: [...groups.filter(g => !others(g)), { id, name: '' }, ...groups.filter(others)], id };
}

// What the rules would do to the contacts already here; nothing is saved.
//   crm: the result; found: [group id, how many]; changed: how many change group;
//   byHand: of those, how many had a group chosen by hand; several: contacts that fit more than one group.
export function applyRules(crm, now = new Date().toISOString()) {
  let groups = crm.groups;
  const found = new Map(), several = [];
  let changed = 0, byHand = 0;
  const contacts = crm.contacts.map(c => {
    const fit = rulesFor(c.name, crm.rules);
    if (!fit.length) return c;
    const g = ruleGroup(groups, fit[0].group);
    groups = g.groups;
    found.set(g.id, (found.get(g.id) || 0) + 1);
    if (new Set(fit.map(r => r.group)).size > 1) several.push({ name: c.name, group: g.id });
    if (c.group !== g.id) { changed++; if (c.sorted) byHand++; } else if (c.sorted) return c;
    return { ...c, group: g.id, sorted: true, updated_at: now };
  });
  return { crm: { ...crm, groups, contacts }, found: [...found], changed, byHand, several };
}

// ---- suggesting a group ----
// A Google label with the group's own name wins; then plain words in the name, company and labels.
const WORDS = [
  ['iqi', /\biqi\b/i],
  ['contractor', /\b(contractors?|contactors?|kontraktor|plumber|electrician|renovation|reno|aircon|wiring|handyman)\b|装修|水电|冷气|承包|木工|油漆/i],
  ['agent', /\b(agents?|ejen|realtor|realty|negotiator)\b|\bREN\s?\d{3,}|中介|经纪/i],
  ['potential', /\b(potential|prospect|buyer|bidder)\b|潜在|准客户|准买家/i],
  ['customer', /\b(customers?|clients?|landlord|tenant)\b|客户|顾客|业主|房东|租客/i],
];
export function guessGroup(contact, groups) {
  const ids = new Set(groups.map(g => g.id));
  const labels = contact.labels.map(l => l.toLowerCase());
  for (const g of groups) {
    const names = [g.name, DEFAULT_GROUPS.find(([id]) => id === g.id)?.[1]].filter(Boolean).map(n => n.toLowerCase());
    if (names.some(n => labels.includes(n))) return g.id;
  }
  const hay = [contact.name, contact.company, ...contact.labels].join(' · ');
  return WORDS.find(([id, re]) => ids.has(id) && re.test(hay))?.[0] || OTHERS;
}

// ---- reading exports: { contacts: [{ name, phones, email, company, labels, note, google_id }], error } ----
const SEP = /\s*:::\s*/;
const SYSTEM_LABEL = /^(my ?contacts|starred|friends|family|coworkers|我的联系人|其他联系人)$/i;
const labelList = v => String(v || '').split(SEP).map(x => x.replace(/^\*\s*/, '').trim()).filter(x => x && !SYSTEM_LABEL.test(x));

export function contactsFromCsv(source) {
  const [header = [], ...rows] = parseCsv(source);
  const names = header.map(x => x.trim().toLowerCase());
  const all = re => names.flatMap((n, i) => (re.test(n) ? [i] : []));
  const phones = all(/^phone \d+ - value$|^(phone|phone number|mobile|mobile phone|tel|电话|手机|手机号码)$/);
  const emails = all(/^e-?mail \d+ - value$|^(e-?mail|e-?mail address|电邮|邮箱)$/);
  if (!phones.length && !emails.length) return { contacts: [], error: 'columns' };
  const full = all(/^(name|full name|file as|姓名|名字)$/);
  const parts = [/^(first name|given name)$/, /^(middle name|additional name)$/, /^(last name|family name)$/].map(re => all(re)[0]).filter(i => i !== undefined);
  const nick = all(/^nickname$/), org = all(/^(organization name|organization 1 - name|company|公司)$/);
  const labels = all(/^(labels|group membership)$/), notes = all(/^(notes|备注)$/);
  const contacts = rows.map(row => {
    const cell = i => (row[i] || '').trim();
    const first = idx => idx.map(cell).find(Boolean) || '';
    const many = idx => idx.flatMap(i => cell(i).split(SEP)).map(x => x.trim()).filter(Boolean);
    const joined = parts.map(cell).filter(Boolean).join(' ');
    const company = first(org), list = many(phones), email = many(emails)[0] || '';
    return { name: joined || first(full) || first(nick) || company || list[0] || email, phones: list, email, company, labels: labelList(first(labels)), note: first(notes), google_id: '' };
  }).filter(c => c.name);
  return { contacts, error: contacts.length ? '' : 'empty' };
}

function quotedPrintable(v) {
  const bytes = [];
  for (const part of v.split(/(=[0-9A-Fa-f]{2})/)) {
    if (/^=[0-9A-Fa-f]{2}$/.test(part)) bytes.push(parseInt(part.slice(1), 16));
    else bytes.push(...new TextEncoder().encode(part));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function contactsFromVcf(source) {
  const lines = [];
  for (const raw of String(source).replace(/^﻿/, '').split(/\r\n|\n|\r/)) {
    const last = lines.length - 1;
    if (last >= 0 && /^[^:]*QUOTED-PRINTABLE[^:]*:/i.test(lines[last]) && lines[last].endsWith('=')) lines[last] = lines[last].slice(0, -1) + raw;
    else if (last >= 0 && /^[ \t]/.test(raw)) lines[last] += raw.slice(1);
    else lines.push(raw);
  }
  const plain = s => s.replace(/\\n/gi, ' ').replace(/\\([,;:\\])/g, '$1').trim();
  const fields = v => v.split(/(?<!\\);/).map(plain);
  const contacts = [];
  let c = null, structured = '';
  for (const l of lines) {
    if (/^BEGIN:VCARD/i.test(l)) { c = { name: '', phones: [], email: '', company: '', labels: [], note: '', google_id: '' }; structured = ''; continue; }
    if (!c) continue;
    if (/^END:VCARD/i.test(l)) {
      c.name ||= structured || c.company || c.phones[0] || c.email;
      if (c.name) contacts.push(c);
      c = null; continue;
    }
    const at = l.indexOf(':');
    if (at < 0) continue;
    const [prop, ...params] = l.slice(0, at).split(';');
    let v = l.slice(at + 1);
    if (params.some(p => /QUOTED-PRINTABLE/i.test(p))) v = quotedPrintable(v);
    const key = prop.replace(/^.*\./, '').toUpperCase();
    if (key === 'FN') c.name = plain(v);
    else if (key === 'N') { const p = fields(v); structured = [p[1], p[2], p[0]].filter(Boolean).join(' '); }
    else if (key === 'TEL') { const p = plain(v).replace(/^tel:/i, ''); if (p) c.phones.push(p); }
    else if (key === 'EMAIL') c.email ||= plain(v);
    else if (key === 'ORG') c.company = fields(v)[0];
    else if (key === 'NOTE') c.note = plain(v);
    else if (key === 'CATEGORIES') c.labels = v.split(',').flatMap(labelList);
  }
  return { contacts, error: contacts.length ? '' : 'empty' };
}

export function contactsFromFile(fileName, source) {
  return /BEGIN:VCARD/i.test(source.slice(0, 200)) || /\.vcf$/i.test(fileName) ? contactsFromVcf(source) : contactsFromCsv(source);
}

// People API answers. labelNames: Map of contact-group resource name → the label's name.
export function contactsFromPeople(people, labelNames = new Map()) {
  return people.map(p => {
    const phones = (p.phoneNumbers || []).map(x => x.canonicalForm || x.value).filter(Boolean);
    const email = p.emailAddresses?.[0]?.value || '', company = p.organizations?.[0]?.name || '';
    const labels = (p.memberships || []).map(m => labelNames.get(m.contactGroupMembership?.contactGroupResourceName)).filter(Boolean);
    return { name: p.names?.[0]?.displayName || company || phones[0] || email, phones, email, company, labels, note: '', google_id: p.resourceName || '' };
  }).filter(c => c.name);
}

// ---- matching ----
// The same person = the same Google id, or the same name with a phone or email in common (or
// neither side has any). A shared phone alone is not enough: an office line belongs to several people.
const nameKey = v => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();
const matchKeys = c => {
  const handles = [...c.phones.map(phoneKey), c.email.toLowerCase()].filter(Boolean);
  return (handles.length ? handles : ['']).map(x => `${nameKey(c.name)}|${x}`);
};
// How a deleted contact is recognised, so that Google does not bring it back (crm.removed).
export const removedKeys = c => [c.google_id, ...matchKeys(c).filter(k => !k.endsWith('|'))].filter(Boolean);
export function contactFinder(contacts) {
  const byGoogle = new Map(), byKey = new Map();
  const remember = c => {
    if (c.google_id) byGoogle.set(c.google_id, c);
    for (const k of matchKeys(c)) if (!byKey.has(k)) byKey.set(k, c);
  };
  contacts.forEach(remember);
  const different = (a, b) => a.google_id && b.google_id && a.google_id !== b.google_id;
  return {
    remember,
    find: c => (c.google_id && byGoogle.get(c.google_id)) || matchKeys(c).map(k => byKey.get(k)).find(m => m && !different(m, c)) || null,
  };
}

// Adds an import to the contacts. Groups, notes and service records the viewer made are kept.
// skipRemoved: contacts deleted here stay away (reading from Google); a chosen file brings them back.
export function mergeImport(crm, incoming, { now = new Date().toISOString(), skipRemoved = false } = {}) {
  const removed = new Set(skipRemoved ? crm.removed : []);
  const contacts = crm.contacts.map(c => ({ ...c }));
  const finder = contactFinder(contacts);
  const ids = new Set(crm.groups.map(g => g.id));
  const count = { added: 0, updated: 0, same: 0 };
  let groups = crm.groups;
  // The viewer's own name rules first, otherwise a guess to be checked.
  const place = c => {
    const rule = rulesFor(c.name, crm.rules)[0];
    if (!rule) { c.group = guessGroup(c, groups); return; }
    const g = ruleGroup(groups, rule.group);
    groups = g.groups; c.group = g.id; c.sorted = true;
  };
  for (const raw of incoming) {
    const c = cleanContact({ ...raw, id: newId('c'), group: OTHERS, created_at: now, updated_at: now }, ids);
    if (!c) continue;
    const old = finder.find(c);
    if (!old && removedKeys(c).some(k => removed.has(k))) continue;
    if (!old) {
      place(c);
      contacts.push(c); finder.remember(c); count.added++;
      continue;
    }
    const before = JSON.stringify(old);
    const seen = new Set(old.phones.map(phoneKey));
    old.phones = [...old.phones, ...c.phones.filter(p => !seen.has(phoneKey(p)))].slice(0, 10);
    if (c.google_id && old.google_id === c.google_id) old.name = c.name;
    for (const k of ['email', 'company', 'note', 'google_id']) old[k] ||= c[k];
    if (c.labels.length) old.labels = c.labels;
    if (!old.sorted && (old.group === OTHERS || rulesFor(old.name, crm.rules).length)) place(old);
    if (JSON.stringify(old) === before) count.same++; else { old.updated_at = now; count.updated++; }
    finder.remember(old);
  }
  return { crm: { ...crm, groups, contacts }, ...count };
}

// Joins a backup from another device: the newer version of each item wins and nothing is
// removed (something deleted on one device comes back if the other still has it).
// A person imported separately on both devices becomes one contact with both histories.
export function mergeBackup(crm, backup) {
  const other = cleanCrm(backup);
  const newer = (a, b) => ((b.updated_at || '') > (a.updated_at || '') ? b : a);
  const groups = [...crm.groups, ...other.groups.filter(g => !crm.groups.some(x => x.id === g.id))];
  const contacts = new Map(crm.contacts.map(c => [c.id, c]));
  const finder = contactFinder(crm.contacts);
  const moved = new Map();
  for (const c of other.contacts) {
    const mine = contacts.get(c.id) || finder.find(c);
    if (!mine) { contacts.set(c.id, c); continue; }
    moved.set(c.id, mine.id);
    contacts.set(mine.id, { ...newer(contacts.get(mine.id), c), id: mine.id });
  }
  const join = (mine, theirs) => {
    const out = new Map(mine.map(x => [x.id, x]));
    for (const x of theirs) {
      const y = { ...x, contact_id: moved.get(x.contact_id) || x.contact_id };
      out.set(y.id, out.has(y.id) ? newer(out.get(y.id), y) : y);
    }
    return [...out.values()];
  };
  return cleanCrm({
    version: CRM_VERSION, groups, contacts: [...contacts.values()], records: join(crm.records, other.records),
    appointments: join(crm.appointments, other.appointments), client_id: crm.client_id || other.client_id, daily: crm.daily, removed: crm.removed,
    rules: JSON.stringify(crm.rules) === JSON.stringify(DEFAULT_RULES) ? other.rules : crm.rules,
  });
}

// ---- appointments ----
export function appointmentState(a, now = localNow()) {
  if (a.done) return 'done';
  if (a.date < now.date || (a.date === now.date && a.time && a.time < now.time)) return 'overdue';
  return a.date === now.date ? 'today' : 'upcoming';
}
export const remindDate = a => addDays(a.date, -a.remind_days);
// Shown as a reminder: not done, and the reminder day has come (this includes missed ones).
export const isDue = (a, now = localNow()) => !a.done && remindDate(a) <= now.date;
export const byWhen = (a, b) => `${a.date} ${a.time || '99'}`.localeCompare(`${b.date} ${b.time || '99'}`);
