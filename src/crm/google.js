// Google for the CRM: reading the viewer's contacts and writing their Google Tasks, with
// their own sign-in. Besides src/briefs/gemini.js this is the only file that goes online,
// and only after the viewer presses a Google button or has switched on the daily import.
//
// Sign-in is a full-page trip to Google and back (OAuth for pages without a server): Google
// returns a pass in the address after "#", valid for about an hour. It is kept for this tab
// only (sessionStorage) and is never written to the CRM, a backup or the repository.
// Permissions asked: read contacts, and manage tasks. Contacts are never changed at Google.

import { PREFIX } from '../storage/local-state.js';
import { phoneKey, remindDate } from './model.js';
import { addDays } from '../core/dates.js';

export const PEOPLE_HOST = 'https://people.googleapis.com';
export const TASKS_HOST = 'https://tasks.googleapis.com';
const ACCOUNTS = 'https://accounts.google.com';
export const CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts.readonly';
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
// Pages the viewer opens themselves (links, not requests).
const CALENDAR = 'https://calendar.google.com';
const WHATSAPP = 'https://wa.me';
export const GOOGLE_CONTACTS_PAGE = 'https://contacts.google.com';
export const GOOGLE_TASKS_PAGE = 'https://tasks.google.com';
export const GOOGLE_CONSOLE_PAGE = 'https://console.cloud.google.com';

const SESSION = `${PREFIX}.google`;
const session = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };

export class GoogleError extends Error {
  constructor(code, detail = '') { super(detail || code); this.code = code; }
}

// ---- sign-in ----
export const redirectUri = (loc = location) => loc.origin + loc.pathname;
// silent: Google answers at once without showing anything; it refuses when the viewer has to act.
export function signInUrl({ clientId, redirect, state, silent = false, account = '' }) {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'token', scope: `${CONTACTS_SCOPE} ${TASKS_SCOPE}`, state, prompt: silent ? 'none' : 'select_account', ...(account ? { login_hint: account } : {}) });
  return `${ACCOUNTS}/o/oauth2/v2/auth?${q}`;
}
// back: for a silent sign-in, the page (#tasks…) to return to.
export function startSignIn(clientId, { silent = false, account = '', back = '' } = {}) {
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  try {
    session().setItem(`${SESSION}.state`, state);
    if (silent) session().setItem(`${SESSION}.back`, back || '#overview'); else session().removeItem(`${SESSION}.back`);
  } catch { throw new GoogleError('storage'); }
  location.assign(signInUrl({ clientId, redirect: redirectUri(), state, silent, account }));
}
// Reads what Google put after "#". null when the address is an ordinary page (#crm…).
export function readReturn(hash, expectedState, now = Date.now()) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  if (!p.has('access_token') && !(p.has('error') && p.has('state'))) return null;
  // Only an answer to a sign-in this tab started is accepted.
  if (!expectedState || p.get('state') !== expectedState) return { error: 'state' };
  if (p.has('error')) return { error: p.get('error') === 'access_denied' ? 'denied' : 'google' };
  const seconds = Number(p.get('expires_in'));
  const life = seconds > 0 ? Math.min(seconds, 86400) : 3600;
  return { pass: { token: p.get('access_token'), until: now + life * 1000 - 60_000, scope: p.get('scope') || '' } };
}
// On start-up: finish a sign-in if this page load is Google sending the viewer back.
export function finishSignIn() {
  let expected = '', back = '';
  try { expected = session().getItem(`${SESSION}.state`) || ''; back = session().getItem(`${SESSION}.back`) || ''; } catch { /* blocked */ }
  const r = readReturn(location.hash, expected);
  if (!r) return null;
  if (back) r.auto = true;
  history.replaceState(null, '', /^#[a-z]+$/.test(back) ? back : '#crm'); // the pass must not stay in the address bar or history
  try {
    session().removeItem(`${SESSION}.state`); session().removeItem(`${SESSION}.back`);
    if (r.pass) session().setItem(`${SESSION}.pass`, JSON.stringify(r.pass));
  } catch { return { error: 'storage', ...(back ? { auto: true } : {}) }; }
  return r;
}
function pass() {
  try {
    const p = JSON.parse(session().getItem(`${SESSION}.pass`) || 'null');
    return p && typeof p.token === 'string' && typeof p.scope === 'string' && p.until > Date.now() ? p : null;
  } catch { return null; }
}
export const isConnected = () => !!pass();
export function disconnect() { try { session().removeItem(`${SESSION}.pass`); } catch { /* blocked */ } }

// ---- requests ----
async function call(url, scope, { method = 'GET', body } = {}) {
  const p = pass();
  if (!p) throw new GoogleError('signin');
  if (!p.scope.split(' ').includes(scope)) throw new GoogleError('permission');
  const headers = { Authorization: `Bearer ${p.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) };
  let res;
  try { res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, referrerPolicy: 'no-referrer' }); } catch { throw new GoogleError('network'); }
  if (res.ok) return res.status === 204 ? null : res.json();
  if (res.status === 401) { disconnect(); throw new GoogleError('signin'); }
  if (res.status === 404 || res.status === 410) throw new GoogleError('missing');
  let reason = '';
  try { reason = (await res.json()).error?.message || ''; } catch { /* no details */ }
  if (res.status === 403) throw new GoogleError(/disabled|has not been used/i.test(reason) ? 'api_off' : 'permission', reason);
  throw new GoogleError(res.status === 429 ? 'busy' : 'google', reason);
}

// Every contact of the signed-in account, as People API persons, with the names of its labels.
export async function fetchContacts(onProgress = () => {}) {
  const labels = new Map();
  const groups = await call(`${PEOPLE_HOST}/v1/contactGroups?pageSize=1000&groupFields=name,groupType`, CONTACTS_SCOPE);
  for (const g of groups.contactGroups || []) if (g.groupType === 'USER_CONTACT_GROUP') labels.set(g.resourceName, g.name);
  const people = [];
  let page = '';
  do {
    const q = new URLSearchParams({ personFields: 'names,phoneNumbers,emailAddresses,organizations,memberships', pageSize: '1000', ...(page ? { pageToken: page } : {}) });
    const r = await call(`${PEOPLE_HOST}/v1/people/me/connections?${q}`, CONTACTS_SCOPE);
    people.push(...(r.connections || []));
    page = r.nextPageToken || '';
    onProgress(people.length);
  } while (page);
  return { people, labels };
}

// What Google Tasks receives. Google keeps only the DATE of a task's due field, so the time is
// written in the title and the due date is the day the viewer wants to be reminded.
export function taskBody(a, contact) {
  const when = a.time ? `${a.date} ${a.time}` : a.date;
  return {
    title: `${when} · ${a.title} · ${contact.name}`.slice(0, 1000),
    notes: [contact.phones[0], a.place].filter(Boolean).join('\n'),
    due: `${remindDate(a)}T00:00:00.000Z`,
    status: a.done ? 'completed' : 'needsAction',
  };
}
const TASK_LIST = `${TASKS_HOST}/tasks/v1/lists/@default/tasks`;
const taskUrl = id => `${TASK_LIST}/${encodeURIComponent(id)}`;
// Creates the task, or updates the one made earlier. Returns its Google id.
export async function saveTask(a, contact) {
  const body = taskBody(a, contact);
  if (a.google_task_id) {
    try { return (await call(taskUrl(a.google_task_id), TASKS_SCOPE, { method: 'PATCH', body })).id; } catch (e) { if (e.code !== 'missing') throw e; } // deleted at Google: make it again
  }
  return (await call(TASK_LIST, TASKS_SCOPE, { method: 'POST', body })).id;
}
export async function deleteTask(id) {
  try { await call(taskUrl(id), TASKS_SCOPE, { method: 'DELETE' }); } catch (e) { if (e.code !== 'missing') throw e; }
}

// ---- links ----
export const whatsappLink = phone => { const k = phoneKey(phone); return k ? `${WHATSAPP}/${k}` : ''; };
// Opens Google Calendar with the appointment filled in (one hour long); the viewer saves it there.
export function calendarLink(a, contact) {
  const day = iso => iso.replace(/-/g, '');
  const two = n => String(n).padStart(2, '0');
  let dates = `${day(a.date)}/${day(addDays(a.date, 1))}`;
  if (a.time) {
    const [hh, mm] = a.time.split(':').map(Number);
    dates = `${day(a.date)}T${two(hh)}${two(mm)}00/${day(hh === 23 ? addDays(a.date, 1) : a.date)}T${two((hh + 1) % 24)}${two(mm)}00`;
  }
  const q = new URLSearchParams({ action: 'TEMPLATE', text: `${a.title} · ${contact.name}`, dates, ctz: 'Asia/Kuala_Lumpur', location: a.place, details: contact.phones[0] || '' });
  return `${CALENDAR}/calendar/render?${q}`;
}
