// CRM: contacts in groups, spoken service records, appointments with reminders, and the
// Google connection. Works without an Excel open. Data: view.crm (src/crm/store.js).

import { h, t, add, drawer, modal, toast } from '../dom.js';
import { pageHead, tile } from '../components.js';
import { view } from '../view-state.js';
import { rerender } from '../router.js';
import { formatDate, isIsoDate } from '../../core/dates.js';
import { builtInName, applyRules, OTHERS, RECORD_KINDS, REMIND_DAYS, localNow, phoneKey, contactsFromFile, contactsFromPeople, appointmentState, remindDate, isDue, byWhen, isClientId, isEmail, isTime } from '../../crm/model.js';
import { isConnected, startSignIn, disconnect, fetchContacts, saveTask, deleteTask, redirectUri, whatsappLink, calendarLink, GOOGLE_CONTACTS_PAGE, GOOGLE_TASKS_PAGE, GOOGLE_CONSOLE_PAGE } from '../../crm/google.js';
import { VOICE_LANGUAGES, voiceSupported, dictate } from '../../crm/voice.js';
import { tr, tl, getLocale } from '../../i18n/i18n.js';

const PAGE = 50;
const ui = { tab: 'contacts', query: '', group: '', unsorted: false, shown: PAGE, selected: new Set(), voiceLang: '', busy: '' };
// What was typed or spoken but not saved yet, per contact: closing a form by accident loses nothing.
const drafts = new Map();

const crm = () => view.crm.read();
const contactOf = id => view.crm.contact(id);
export function groupName(g) { return g.name || tr(builtInName(g.id) || 'Others'); }
const nameOfGroup = id => groupName(crm().groups.find(g => g.id === id) || { id: OTHERS, name: '' });
const when = x => `${formatDate(x.date)}${x.time ? ` ${x.time}` : ''}`;
const remindText = n => (n === 0 ? tr('On the day') : tr('{0} day(s) before', n));
const ext = (href, label, cls = 'btn small') => h('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer' }, label);
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
const options = (list, value) => list.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value) }, label));
const groupOptions = value => options(crm().groups.map(g => [g.id, groupName(g)]), value);

export const dueAppointments = () => crm().appointments.filter(a => isDue(a)).sort(byWhen);

function saved(ok) {
  if (ok) toast(view.persistent ? tr('Saved in this browser') : tr('Saved for this visit only (this browser does not allow saving)'));
  else toast(tr('Could not save in this browser. The change was not kept.'), { error: true, ms: 7000 });
  return !!ok;
}

const GOOGLE_MESSAGES = {
  signin: () => tr('Please connect Google first (Import & settings). A connection lasts about an hour.'),
  permission: () => tr('Google did not give permission for this. Connect again and tick both boxes (contacts and tasks).'),
  api_off: () => tr('This Google project has not switched on the People API or the Google Tasks API yet (setup step 1).'),
  network: () => tr('Could not reach Google. Check your internet connection.'),
  busy: () => tr('Google is busy. Please try again in a minute.'),
  denied: () => tr('You cancelled the Google sign-in. Nothing was changed.'),
  state: () => tr('This Google sign-in was not started from this tab, so it was not accepted. Please connect again.'),
  storage: () => tr('This browser blocks the storage needed to sign in to Google.'),
};
const googleMessage = code => (GOOGLE_MESSAGES[code] || (() => tr('Google could not finish this. Please try again.')))();
const googleFailed = e => { console.error(e); toast(googleMessage(e.code), { error: true, ms: 8000 }); };

// Called once at start-up with the result of a Google sign-in (src/main.js).
export function afterSignIn(result) {
  if (result.auto) { if (result.error) dailyFailed(); else runDailyImport(); return; }
  ui.tab = 'setup';
  if (result.error) toast(googleMessage(result.error), { error: true, ms: 8000 });
  else {
    toast(tr('Google is connected for about an hour.'));
    if (dailyMissed()) runDailyImport();
  }
}

// ---- daily import from Google ----
// A page without a server cannot work while it is closed, so this runs the first time the
// dashboard is opened each day: a quick trip to Google and back, then the new contacts.
const dailyMissed = () => crm().daily.on && crm().daily.done !== localNow().date;
const dailyFailed = () => toast(tr('Today\'s automatic import needs you: open CRM and press Connect Google.'), { error: true, ms: 9000 });

export function startDailyImport() {
  const s = crm(), today = localNow().date;
  if (!s.daily.on || !s.client_id || s.daily.tried === today || navigator.onLine === false || !/^https?:$/.test(location.protocol)) return;
  // Written down first and read back: whatever happens, it is tried once a day and cannot loop.
  if (!view.crm.setDaily({ tried: today }) || crm().daily.tried !== today) return;
  if (isConnected()) { runDailyImport(); return; }
  try { startSignIn(s.client_id, { silent: true, account: s.daily.account, back: location.hash }); } catch (e) { console.error(e); dailyFailed(); }
}

async function runDailyImport() {
  try {
    const { people, labels } = await fetchContacts();
    const r = view.crm.importContacts(contactsFromPeople(people, labels), { skipRemoved: true });
    if (!r) { saved(false); return; }
    view.crm.setDaily({ tried: localNow().date, done: localNow().date });
    toast(r.added || r.updated ? tr('Daily import: {0} new contact(s), {1} updated.', r.added, r.updated) : tr('Daily import: no new contacts today.'), { ms: 6000 });
    // Show them, unless the viewer is already busy with something.
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (view.page === 'crm' && !typing && !document.querySelector('#modal-root')?.childElementCount) rerender();
  } catch (e) { console.error(e); if (e.code === 'signin') dailyFailed(); else googleFailed(e); }
}

function dailyCard(on) {
  const s = crm(), d = s.daily;
  const account = h('input', { type: 'text', inputmode: 'email', value: d.account, placeholder: 'name@gmail.com', autocomplete: 'off' });
  const box = h('input', { type: 'checkbox', checked: d.on, disabled: !d.on && !on, onchange: () => {
    const email = account.value.trim();
    if (box.checked && !isEmail(email)) { box.checked = false; toast(tr('Please enter the Gmail address your phone contacts are kept in.'), { error: true }); account.focus(); return; }
    if (!saved(view.crm.setDaily({ on: box.checked, account: email }))) { box.checked = d.on; return; }
    rerender();
    if (box.checked) runDailyImport();
  } });
  return h('div', { class: 'crm-appt' }, h('label', { class: 'row crm-check' }, box, h('b', {}, tr('Import new contacts every day'))),
    t('p', tr('The first time you open this dashboard each day, it reads Google Contacts and adds the new ones, sorted by your name rules. It cannot run while the dashboard is closed. Contacts you deleted here are not added again.'), 'small'),
    field(tr('Gmail address of your contacts'), account),
    t('p', d.done ? tr('Last automatic import: {0}', formatDate(d.done)) : tr('No automatic import yet.'), 'small muted'),
    !d.on && !on ? t('p', tr('Connect Google first, then switch this on.'), 'small muted') : null,
    t('p', tr('While your Google project is in "Testing", Google asks you to approve again about every 7 days: press Connect Google then.'), 'small muted'));
}

export function renderCrm() {
  const s = crm();
  const root = h('div', { class: 'crm' }, pageHead(tl('CRM'), h('button', { class: 'btn primary small', onclick: () => pickContact() }, tl('+ Add service record'))));
  const due = dueAppointments();
  if (due.length) {
    add(root, h('div', { class: 'banner warning' }, h('b', {}, tr('{0} appointment(s) need attention', due.length)),
      h('ul', { class: 'small crm-due' }, ...due.slice(0, 4).map(a => h('li', {}, h('a', { href: '#crm', onclick: e => { e.preventDefault(); contactDrawer(a.contact_id); } }, `${when(a)} · ${a.title} · ${contactOf(a.contact_id)?.name || ''}`), ' ', stateChip(a)))),
      due.length > 4 ? t('p', tr(' (+{0} more)', due.length - 4), 'small') : null));
  }
  if (dailyMissed() && s.daily.tried === localNow().date && !isConnected()) {
    add(root, h('div', { class: 'banner warning' }, h('b', {}, tr('Today\'s automatic import has not run.')), ' ',
      h('button', { class: 'btn small', onclick: () => { try { startSignIn(s.client_id, { account: s.daily.account }); } catch (e) { googleFailed(e); } } }, tl('Connect Google'))));
  }
  const tabs = [
    ['contacts', tr('Contacts'), s.contacts.length],
    ['appointments', tr('Appointments'), s.appointments.filter(a => !a.done).length],
    ['records', tr('Service records'), s.records.length],
    ['setup', tr('Import & settings'), null],
  ];
  add(root, h('div', { class: 'pill-tabs', role: 'tablist' }, ...tabs.map(([id, label, n]) => h('button', { class: ui.tab === id ? 'active' : '', role: 'tab', 'aria-selected': String(ui.tab === id), onclick: () => { ui.tab = id; rerender(); } }, n === null ? label : `${label} (${n})`))));
  add(root, { contacts: contactsTab, appointments: appointmentsTab, records: recordsTab, setup: setupTab }[ui.tab]());
  return root;
}

// ---- contacts ----
function contactsTab() {
  const root = h('div');
  if (!crm().contacts.length) {
    add(root, h('div', { class: 'card' }, t('h2', tr('Start with your contacts')),
      t('p', tr('Import the contacts of your phone once, then put them into groups. They are kept in this browser only.')),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => { ui.tab = 'setup'; rerender(); } }, tl('Import contacts')), h('button', { class: 'btn', onclick: () => editContact() }, tl('+ Add contact')))));
    return root;
  }
  const groups = h('div', { class: 'pill-tabs' }), bulk = h('div', { class: 'crm-bulk' }), holder = h('div', { class: 'card' });
  const matches = () => {
    const q = ui.query.trim().toLowerCase(), digits = q.replace(/\D/g, ''), key = phoneKey(q) || digits;
    return crm().contacts.filter(c => (!ui.group || c.group === ui.group) && (!ui.unsorted || !c.sorted)
      && (!q || `${c.name} ${c.company} ${c.email} ${c.labels.join(' ')} ${c.note}`.toLowerCase().includes(q) || (digits.length >= 3 && c.phones.some(p => p.replace(/\D/g, '').includes(digits) || phoneKey(p).includes(key)))))
      .sort((a, b) => a.name.localeCompare(b.name, getLocale()));
  };
  const draw = () => {
    const s = crm();
    groups.textContent = ''; bulk.textContent = ''; holder.textContent = '';
    const pick = (active, label, onclick) => h('button', { class: active ? 'active' : '', 'aria-pressed': String(active), onclick: () => { onclick(); ui.shown = PAGE; ui.selected.clear(); draw(); } }, label);
    add(groups, pick(!ui.group && !ui.unsorted, `${tr('All')} (${s.contacts.length})`, () => { ui.group = ''; ui.unsorted = false; }),
      ...s.groups.map(g => pick(ui.group === g.id, `${groupName(g)} (${s.contacts.filter(c => c.group === g.id).length})`, () => { ui.group = g.id; ui.unsorted = false; })),
      pick(ui.unsorted, `${tr('To check')} (${s.contacts.filter(c => !c.sorted).length})`, () => { ui.unsorted = true; ui.group = ''; }));
    const list = matches(), shown = list.slice(0, ui.shown);
    if (ui.unsorted) add(bulk, t('p', tr('These groups are guesses from the name, company and Google labels. Choose the right group, or tick contacts and confirm them together.'), 'small muted'));
    const target = h('select', { 'aria-label': tr('Group') }, h('option', { value: '' }, tr('Choose a group…')), ...groupOptions(''));
    const selected = shown.filter(c => ui.selected.has(c.id));
    const allBox = h('input', { type: 'checkbox', checked: shown.length > 0 && selected.length === shown.length, onchange: e => { for (const c of shown) ui.selected[e.target.checked ? 'add' : 'delete'](c.id); draw(); } });
    add(bulk, h('div', { class: 'row' }, h('label', { class: 'small row' }, allBox, tr('Select the {0} shown', shown.length)),
      selected.length ? [h('span', { class: 'small' }, tr('{0} selected', selected.length)), target,
        h('button', { class: 'btn small primary', onclick: () => { if (target.value && saved(view.crm.setGroup(selected.map(c => c.id), target.value))) { ui.selected.clear(); draw(); } } }, tl('Move to group')),
        h('button', { class: 'btn small', onclick: () => confirmGroups(selected) }, tl('Groups are right'))] : null));
    if (!list.length) add(holder, t('div', tr('Nothing here.'), 'empty'));
    for (const c of shown) add(holder, contactRow(c));
    if (list.length > shown.length) add(holder, h('button', { class: 'btn small', onclick: () => { ui.shown += PAGE; draw(); } }, tl('Show more')));
    add(holder, t('p', tr('{0} of {1}', shown.length, list.length), 'small muted'));
  };
  // Keep each guessed group and mark it as checked.
  const confirmGroups = list => {
    const byGroup = new Map();
    for (const c of list) byGroup.set(c.group, [...(byGroup.get(c.group) || []), c.id]);
    if (saved([...byGroup].every(([g, ids]) => view.crm.setGroup(ids, g)))) { ui.selected.clear(); draw(); }
  };
  const contactRow = c => {
    const wa = whatsappLink(c.phones[0]);
    return h('div', { class: 'crm-row' },
      h('input', { type: 'checkbox', 'aria-label': tr('Select {0}', c.name), checked: ui.selected.has(c.id), onchange: e => { ui.selected[e.target.checked ? 'add' : 'delete'](c.id); draw(); } }),
      h('button', { class: 'crm-name', onclick: () => contactDrawer(c.id) }, h('b', {}, c.name), h('span', { class: 'small muted' }, [c.phones[0], c.company].filter(Boolean).join(' · ') || c.email || '—')),
      h('select', { 'aria-label': tr('Group of {0}', c.name), class: c.sorted ? '' : 'guess', onchange: e => { saved(view.crm.setGroup([c.id], e.target.value)); draw(); } }, ...groupOptions(c.group)),
      h('div', { class: 'row crm-actions' }, wa ? ext(wa, 'WhatsApp', 'btn small ghost') : null, h('button', { class: 'btn small', onclick: () => recordForm(c.id) }, tl('+ Record'))));
  };
  const search = h('input', { type: 'search', value: ui.query, placeholder: tr('Name, phone or company…'), 'aria-label': tr('Search contacts'), oninput: e => { ui.query = e.target.value; ui.shown = PAGE; ui.selected.clear(); draw(); } });
  draw();
  add(root, h('div', { class: 'row crm-search' }, search, h('button', { class: 'btn small', onclick: () => editContact() }, tl('+ Add contact')), h('button', { class: 'btn small primary', onclick: sortByName }, tl('Sort by name'))), groups, bulk, holder);
  return root;
}

// Shows what the name rules would do; nothing changes until the viewer agrees.
function sortByName() {
  const s = crm(), r = applyRules(s);
  const name = id => groupName(r.crm.groups.find(g => g.id === id));
  const total = r.found.reduce((n, [, x]) => n + x, 0);
  modal(tr('Sort contacts by name'), h('div', {},
    t('p', tr('{0} of {1} contacts have one of your words in their name. {2} of them change group.', total, s.contacts.length, r.changed)),
    r.found.length ? h('dl', { class: 'kv' }, ...r.crm.groups.filter(g => r.found.some(([id]) => id === g.id)).map(g => [t('dt', name(g.id)), t('dd', String(r.found.find(([id]) => id === g.id)[1]))])) : null,
    r.byHand ? t('p', tr('! {0} of them are in a group you confirmed before. They move too.', r.byHand), 'small') : null,
    r.several.length ? h('details', {}, h('summary', {}, tr('{0} contact(s) fit more than one group: the first rule wins', r.several.length)),
      h('ul', { class: 'small' }, ...r.several.slice(0, 100).map(x => h('li', {}, `${x.name} → ${name(x.group)}`)))) : null,
    t('p', tr('All other contacts stay where they are. You can change the words and their order in Import & settings.'), 'small muted')), { actions: [
    { label: tl('Sort now'), primary: true, onclick: () => {
      const done = view.crm.applyRules();
      if (!done) { saved(false); return; }
      toast(tr('{0} contact(s) sorted by name.', total), { ms: 6000 });
      Object.assign(ui, { tab: 'contacts', group: '', unsorted: false, query: '', shown: PAGE }); ui.selected.clear();
      rerender();
    } }] });
}

function rulesCard() {
  const s = crm(), card = h('div', { class: 'card' });
  const save = rules => { if (saved(view.crm.setRules(rules))) rerender(); };
  const word = h('input', { type: 'text', maxlength: 40, placeholder: tr('Word in the name'), 'aria-label': tr('Word in the name') });
  const group = h('select', { 'aria-label': tr('Group') }, h('option', { value: '' }, tr('Choose a group…')), ...groupOptions(''));
  const addRule = () => {
    const w = word.value.trim();
    if (!w || !group.value) { toast(tr('Please enter a word and choose a group.'), { error: true }); return; }
    if (s.rules.some(r => r.word.toLowerCase() === w.toLowerCase())) { toast(tr('There is already a rule for this word.'), { error: true }); return; }
    save([...s.rules, { word: w, group: group.value }]);
  };
  add(card, t('h2', tr('Sort by name')),
    t('p', tr('A contact whose name contains the word goes into that group. If several fit, the one higher in the list wins. New imports follow these rules too.')),
    h('button', { class: 'btn primary', disabled: !s.contacts.length, onclick: sortByName }, tl('Sort by name')),
    h('details', {}, h('summary', {}, tr('Rules ({0})', s.rules.length)),
      ...s.rules.map((r, i) => h('div', { class: 'crm-group' }, h('span', {}, h('b', {}, r.word), ` → ${groupName(s.groups.find(g => g.id === r.group) || { id: r.group, name: '' })}`),
        h('span', { class: 'row' }, i ? h('button', { class: 'btn small ghost', 'aria-label': tr('Move {0} up', r.word), onclick: () => { const x = s.rules.slice(); [x[i - 1], x[i]] = [x[i], x[i - 1]]; save(x); } }, '↑') : null,
          h('button', { class: 'btn small ghost danger', onclick: () => save(s.rules.filter(x => x !== r)) }, tl('Delete'))))),
      h('div', { class: 'row crm-search' }, word, group, h('button', { class: 'btn', onclick: addRule }, tl('+ Add rule')))));
  card.querySelector('details').addEventListener('toggle', e => { ui.rulesOpen = e.target.open; });
  card.querySelector('details').open = !!ui.rulesOpen;
  return card;
}

function editContact(c = null) {
  const name = h('input', { type: 'text', value: c?.name || '', maxlength: 120 });
  const phones = h('input', { type: 'text', value: (c?.phones || []).join(', '), inputmode: 'tel' });
  const email = h('input', { type: 'text', value: c?.email || '', inputmode: 'email' });
  const company = h('input', { type: 'text', value: c?.company || '', maxlength: 120 });
  const group = h('select', {}, ...groupOptions(c?.group || ui.group || OTHERS));
  const note = h('textarea', { maxlength: 2000 }); note.value = c?.note || '';
  modal(c ? tr('Edit contact') : tr('Add contact'), h('div', {}, field(tr('Name'), name), field(tr('Phone (several: separate with a comma)'), phones), field(tr('Email'), email), field(tr('Company'), company), field(tr('Group'), group), field(tr('Notes'), note)), { actions: [
    { label: tl('Save'), primary: true, onclick: () => {
      const list = phones.value.split(/[,;，；]/).map(x => x.trim()).filter(Boolean);
      if (!name.value.trim() && !list.length) { toast(tr('Please enter a name or a phone number.'), { error: true }); return true; }
      const id = view.crm.saveContact({ labels: [], google_id: '', ...c, name: name.value.trim() || list[0], phones: list, email: email.value.trim(), company: company.value.trim(), group: group.value, sorted: true, note: note.value.trim() });
      if (!saved(id)) return true;
      rerender(); setTimeout(() => contactDrawer(id)); // after this dialog has closed
      return false;
    } },
  ] });
}

export function contactDrawer(id) {
  const c = contactOf(id);
  if (!c) return;
  const s = crm();
  const appts = s.appointments.filter(a => a.contact_id === id).sort((a, b) => Number(a.done) - Number(b.done) || byWhen(a, b));
  const records = s.records.filter(r => r.contact_id === id).sort((a, b) => byWhen(b, a));
  const wa = whatsappLink(c.phones[0]);
  drawer(c.name, h('div', { class: 'stack crm' },
    h('div', { class: 'row' }, h('button', { class: 'btn primary small', onclick: () => recordForm(id) }, tl('+ Add service record')),
      wa ? ext(wa, 'WhatsApp') : null, c.phones[0] ? h('a', { class: 'btn small', href: `tel:${c.phones[0].replace(/[^\d+]/g, '')}` }, tl('Call')) : null,
      h('button', { class: 'btn small ghost', onclick: () => editContact(c) }, tl('Edit')), h('button', { class: 'btn small ghost danger', onclick: () => removeContact(c) }, tl('Delete'))),
    h('dl', { class: 'kv' },
      t('dt', tr('Group')), h('dd', {}, h('select', { 'aria-label': tr('Group'), onchange: e => { saved(view.crm.setGroup([id], e.target.value)); rerender(); } }, ...groupOptions(c.group))),
      t('dt', tr('Phone')), t('dd', c.phones.join(', ') || '—'), t('dt', tr('Email')), t('dd', c.email || '—'), t('dt', tr('Company')), t('dd', c.company || '—'),
      c.labels.length ? [t('dt', tr('Google labels')), t('dd', c.labels.join(', '))] : null, t('dt', tr('Notes')), t('dd', c.note || '—')),
    t('h3', `${tr('Appointments')} (${appts.length})`), appts.length ? h('div', {}, ...appts.map(a => appointmentRow(a, { person: false }))) : t('p', tr('No appointments yet.'), 'muted'),
    t('h3', `${tr('Service records')} (${records.length})`), records.length ? h('div', {}, ...records.map(r => recordRow(r, { person: false }))) : t('p', tr('No service records yet.'), 'muted')));
}

function removeContact(c) {
  const s = crm(), n = s.records.filter(r => r.contact_id === c.id).length, m = s.appointments.filter(a => a.contact_id === c.id).length;
  modal(tr('Delete {0}?', c.name), t('p', tr('This also deletes {0} service record(s) and {1} appointment(s) from this browser. It cannot be undone. Google is not changed.', n, m)), { actions: [
    { label: tl('Delete'), danger: true, onclick: () => { saved(view.crm.deleteContact(c.id)); rerender(); } }] });
}

// ---- service records ----
// Choose the person first, when the form is not opened from a contact.
function pickContact() {
  if (!crm().contacts.length) { ui.tab = 'contacts'; rerender(); editContact(); return; }
  const list = h('div');
  const search = h('input', { type: 'search', placeholder: tr('Name, phone or company…'), 'aria-label': tr('Search contacts'), oninput: () => draw() });
  const draw = () => {
    const q = search.value.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    list.textContent = '';
    const found = crm().contacts.filter(c => !q || `${c.name} ${c.company}`.toLowerCase().includes(q) || (digits.length >= 3 && c.phones.some(p => p.replace(/\D/g, '').includes(digits)))).sort((a, b) => a.name.localeCompare(b.name, getLocale()));
    if (!found.length) add(list, t('div', tr('Nothing here.'), 'empty'));
    for (const c of found.slice(0, 20)) add(list, h('div', { class: 'crm-row pick' }, h('button', { class: 'crm-name', onclick: () => recordForm(c.id) }, h('b', {}, c.name), h('span', { class: 'small muted' }, [c.phones[0], nameOfGroup(c.group)].filter(Boolean).join(' · ')))));
  };
  draw();
  drawer(tr('Who is this record about?'), h('div', { class: 'stack crm' }, search, list));
  search.focus();
}

function recordForm(contactId, record = null) {
  const c = contactOf(contactId);
  if (!c) return;
  const now = localNow(), key = record?.id || contactId, d = drafts.get(key) || {};
  const keep = () => drafts.set(key, { text: area.value, kind: kind.value, date: date.value, time: time.value, hasAppt: withAppt.checked, appt: readAppt() });
  const kind = h('select', { onchange: () => keep() }, ...options(RECORD_KINDS.map(k => [k, tr(k)]), d.kind || record?.kind || 'WhatsApp'));
  const date = h('input', { type: 'date', value: d.date || record?.date || now.date, onchange: () => keep() });
  const time = h('input', { type: 'time', value: d.time ?? (record ? record.time : now.time), onchange: () => keep() });
  const area = h('textarea', { rows: 6, maxlength: 5000, placeholder: tr('What did you talk about? What does the customer want? What is next?'), oninput: () => keep() });
  area.value = d.text ?? record?.text ?? '';
  const withAppt = h('input', { type: 'checkbox', checked: !!d.hasAppt, onchange: () => { apptBox.hidden = !withAppt.checked; keep(); } });
  const [apptBox, readAppt] = appointmentFields({ title: '', date: '', time: '', place: '', remind_days: 0, ...d.appt }, () => keep());
  apptBox.hidden = !withAppt.checked;
  const save = async e => {
    if (!area.value.trim()) { toast(tr('Please say or type the record first.'), { error: true }); return; }
    if (!isIsoDate(date.value)) { toast(tr('Please choose a date.'), { error: true }); return; }
    const appt = withAppt.checked ? readAppt() : null;
    if (appt && !checkAppt(appt)) return;
    e.target.disabled = true;
    const r = view.crm.saveRecord({ ...record, contact_id: contactId, kind: kind.value, date: date.value, time: time.value, text: area.value.trim() }, appt ? { ...appt, done: false, google_task_id: '', needs_sync: false } : null);
    if (!saved(r)) { e.target.disabled = false; return; }
    drafts.delete(key);
    if (r.appointment && isConnected()) await sendToGoogle(r.appointment);
    rerender(); contactDrawer(contactId);
  };
  drawer(record ? tr('Edit service record') : tr('Service record: {0}', c.name), h('div', { class: 'crm' },
    voiceBox(area), field(tr('Record'), area),
    h('div', { class: 'crm-fields' }, field(tr('Type'), kind), field(tr('Date'), date), field(tr('Time'), time)),
    record ? null : [h('label', { class: 'row crm-check' }, withAppt, h('b', {}, tr('Also make an appointment'))), apptBox],
    h('div', { class: 'row crm-save' }, h('button', { class: 'btn primary', onclick: save }, tl('Save')), h('button', { class: 'btn ghost', onclick: () => { drafts.delete(key); contactDrawer(contactId); } }, tl('Cancel')))));
}

function voiceBox(area) {
  if (!voiceSupported()) return t('p', tr('This browser cannot turn speech into text here. Tap the record box and use the microphone key on your phone keyboard, or open this page in Chrome.'), 'small muted');
  const lang = h('select', { 'aria-label': tr('Speech language'), onchange: e => { ui.voiceLang = e.target.value; running?.stop(); } }, ...options(VOICE_LANGUAGES, ui.voiceLang || (getLocale() === 'zh-CN' ? 'zh-CN' : 'en-GB')));
  const live = h('p', { class: 'small crm-live', 'aria-live': 'polite' });
  let running = null;
  const button = h('button', { class: 'btn primary crm-mic', onclick: () => {
    if (running) { running.stop(); return; }
    running = dictate(area, lang.value, {
      onState: on => { button.classList.toggle('on', on); button.textContent = on ? tl('Stop recording') : tl('Speak'); if (!on) running = null; },
      onInterim: text => { live.textContent = text; },
      onError: code => toast(code === 'not-allowed' ? tr('The microphone is blocked. Allow it for this page in the browser, then try again.') : tr('Speech recognition stopped ({0}). You can type instead.', code), { error: true, ms: 7000 }),
    });
  } }, tl('Speak'));
  return h('div', { class: 'crm-voice' }, h('div', { class: 'row' }, button, lang), live,
    t('p', tr('Your speech becomes text; no sound is kept. The browser sends the sound to its own service to recognise it (Chrome: Google). Check names, prices and dates before saving.'), 'small muted'));
}

function recordRow(r, { person = true } = {}) {
  const c = contactOf(r.contact_id);
  return h('div', { class: 'crm-item' },
    h('div', { class: 'row small' }, h('b', {}, when(r)), h('span', { class: 'status' }, tr(r.kind)), person ? h('a', { href: '#crm', onclick: e => { e.preventDefault(); contactDrawer(r.contact_id); } }, c?.name || '') : null),
    h('p', { class: 'crm-text' }, r.text),
    h('div', { class: 'row' }, h('button', { class: 'btn small ghost', onclick: () => recordForm(r.contact_id, r) }, tl('Edit')), h('button', { class: 'btn small ghost danger', onclick: () => modal(tr('Delete this service record?'), t('p', tr('It cannot be undone. Its appointment, if any, is kept.')), { actions: [{ label: tl('Delete'), danger: true, onclick: () => { saved(view.crm.deleteRecord(r.id)); rerender(); } }] }) }, tl('Delete'))));
}

function recordsTab() {
  const list = crm().records.slice().sort((a, b) => byWhen(b, a));
  const holder = h('div', { class: 'card' });
  let shown = PAGE, query = '';
  const draw = () => {
    holder.textContent = '';
    const found = list.filter(r => !query || `${r.text} ${contactOf(r.contact_id)?.name || ''}`.toLowerCase().includes(query));
    if (!found.length) add(holder, t('div', tr('No service records yet.'), 'empty'));
    for (const r of found.slice(0, shown)) add(holder, recordRow(r));
    if (found.length > shown) add(holder, h('button', { class: 'btn small', onclick: () => { shown += PAGE; draw(); } }, tl('Show more')));
  };
  draw();
  return h('div', {}, h('div', { class: 'row crm-search' }, h('input', { type: 'search', placeholder: tr('Search…'), 'aria-label': tr('Search…'), oninput: e => { query = e.target.value.trim().toLowerCase(); draw(); } })), holder);
}

// ---- appointments ----
function appointmentFields(a, onchange = () => {}) {
  const title = h('input', { type: 'text', value: a.title, maxlength: 200, placeholder: tr('For example: view the unit, attend the auction'), oninput: onchange });
  const date = h('input', { type: 'date', value: a.date, onchange });
  const time = h('input', { type: 'time', value: a.time, onchange });
  const place = h('input', { type: 'text', value: a.place, maxlength: 200, oninput: onchange });
  const remind = h('select', { onchange }, ...options(REMIND_DAYS.map(n => [n, remindText(n)]), a.remind_days));
  const box = h('div', { class: 'crm-appt' }, field(tr('What'), title),
    h('div', { class: 'crm-fields' }, field(tr('Date'), date), field(tr('Time'), time), field(tr('Remind me'), remind)), field(tr('Place'), place),
    t('p', isConnected() ? tr('A Google Task is made when you save.') : tr('Google is not connected: the appointment is saved here, and you can send it to Google Tasks later.'), 'small muted'));
  return [box, () => ({ title: title.value.trim(), date: date.value, time: time.value, place: place.value.trim(), remind_days: Number(remind.value) })];
}
function checkAppt(a) {
  if (a.title && isIsoDate(a.date) && (!a.time || isTime(a.time))) return true;
  toast(tr('An appointment needs a title and a date.'), { error: true });
  return false;
}

function editAppointment(a) {
  const [box, read] = appointmentFields(a);
  modal(tr('Edit appointment'), box, { actions: [{ label: tl('Save'), primary: true, onclick: async () => {
    const patch = read();
    if (!checkAppt(patch)) return true;
    await changeAppointment(a, patch);
    return false;
  } }] });
}

// Saves here first, then brings the Google Task (if there is one) up to date.
async function changeAppointment(a, patch) {
  const row = view.crm.saveAppointment({ ...a, ...patch, needs_sync: !!a.google_task_id });
  if (!saved(row)) return;
  if (row.google_task_id && isConnected()) await sendToGoogle(row);
  rerender();
}

async function sendToGoogle(a) {
  const c = contactOf(a.contact_id);
  if (!c) return false;
  try {
    const id = await saveTask(a, c);
    const ok = view.crm.saveAppointment({ ...a, google_task_id: id, needs_sync: false });
    toast(ok ? tr('Saved, and added to Google Tasks.') : tr('Could not save in this browser. The change was not kept.'), { error: !ok });
    return !!ok;
  } catch (e) { googleFailed(e); return false; }
}

function stateChip(a) {
  const st = appointmentState(a);
  return h('span', { class: `status ${{ done: 'completed', overdue: 'crm-late', today: 'accepted', upcoming: '' }[st]}` }, { done: tr('Done'), overdue: tr('! Past'), today: tr('Today'), upcoming: tr('Upcoming') }[st]);
}

function appointmentRow(a, { person = true } = {}) {
  const c = contactOf(a.contact_id);
  const refresh = () => { rerender(); if (!person) contactDrawer(a.contact_id); };
  const google = a.google_task_id && !a.needs_sync
    ? h('span', { class: 'small muted' }, tr('In Google Tasks'))
    : h('button', { class: 'btn small', onclick: async e => {
      if (!isConnected()) { toast(googleMessage('signin'), { error: true, ms: 6000 }); return; }
      e.target.disabled = true; await sendToGoogle(a); refresh();
    } }, a.google_task_id ? tl('Update Google Tasks') : tl('Add to Google Tasks'));
  return h('div', { class: 'crm-item' },
    h('div', { class: 'row small' }, h('b', {}, when(a)), stateChip(a), person ? h('a', { href: '#crm', onclick: e => { e.preventDefault(); contactDrawer(a.contact_id); } }, c?.name || '') : null),
    h('p', { class: 'crm-text' }, h('b', {}, a.title), a.place ? ` · ${a.place}` : ''),
    t('p', tr('Reminder: {0} ({1})', remindText(a.remind_days), formatDate(remindDate(a))), 'small muted'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: async () => { await changeAppointment(a, { done: !a.done }); refresh(); } }, a.done ? tl('Open again') : tl('Mark done')),
      google, a.done ? null : ext(calendarLink(a, c), tl('Google Calendar ↗')),
      h('button', { class: 'btn small ghost', onclick: () => editAppointment(a) }, tl('Edit')),
      h('button', { class: 'btn small ghost danger', onclick: () => removeAppointment(a) }, tl('Delete'))));
}

function removeAppointment(a) {
  const there = !!a.google_task_id, on = isConnected();
  modal(tr('Delete this appointment?'), t('p', there ? (on ? tr('Its Google Task is deleted too.') : tr('Google is not connected, so its Google Task stays. Delete that one in Google Tasks.')) : tr('It cannot be undone.')), { actions: [{ label: tl('Delete'), danger: true, onclick: async () => {
    if (there && on) { try { await deleteTask(a.google_task_id); } catch (e) { googleFailed(e); return true; } }
    saved(view.crm.deleteAppointment(a.id)); rerender();
    return false;
  } }] });
}

function appointmentsTab() {
  const all = crm().appointments.slice().sort(byWhen);
  const open = all.filter(a => !a.done), done = all.filter(a => a.done).reverse();
  const count = st => open.filter(a => appointmentState(a) === st).length;
  const block = (title, list, empty) => h('div', { class: 'card' }, t('h2', `${title} (${list.length})`), list.length ? h('div', {}, ...list.map(a => appointmentRow(a))) : t('div', empty, 'empty'));
  return h('div', {}, h('div', { class: 'tiles' }, tile({ label: tr('Today'), value: String(count('today')) }), tile({ label: tr('Past, not done'), value: String(count('overdue')), cls: count('overdue') ? 'warn-tile' : '' }), tile({ label: tr('Upcoming'), value: String(count('upcoming')) })),
    block(tr('Open appointments'), open, tr('No appointments yet. Add one while writing a service record.')), done.length ? block(tr('Done'), done.slice(0, PAGE), '') : null);
}

// ---- import & settings ----
function pickFile(accept, use) {
  const input = h('input', { type: 'file', accept, hidden: true, onchange: async () => {
    const file = input.files?.[0]; input.remove();
    if (!file) return;
    if (file.size > 20_000_000) { toast(tr('This file is too large.'), { error: true }); return; }
    try { await use(file.name, await file.text()); } catch (e) { console.error(e); toast(tr('This file could not be read.'), { error: true, ms: 6000 }); }
  } });
  document.body.append(input); input.click();
}

function imported(list, options) {
  const r = view.crm.importContacts(list, options);
  if (!r) { toast(tr('Could not save in this browser. The change was not kept.'), { error: true, ms: 7000 }); return; }
  toast(tr('{0} contact(s) added, {1} updated, {2} already here.', r.added, r.updated, r.same), { ms: 7000 });
  Object.assign(ui, { tab: 'contacts', group: '', unsorted: r.added > 0, query: '', shown: PAGE }); ui.selected.clear();
  rerender();
}

const importFile = () => pickFile('.csv,.vcf,text/csv,text/vcard,text/x-vcard', (name, source) => {
  const r = contactsFromFile(name, source);
  if (r.error) toast(r.error === 'columns' ? tr('No phone or email column was found. In Google Contacts choose Export → Google CSV.') : tr('No contacts were found in this file.'), { error: true, ms: 8000 });
  else imported(r.contacts);
});

async function importGoogle() {
  if (ui.busy) return;
  ui.busy = tr('Reading Google Contacts…'); rerender();
  try {
    const { people, labels } = await fetchContacts();
    ui.busy = '';
    imported(contactsFromPeople(people, labels), { skipRemoved: true });
  } catch (e) { ui.busy = ''; googleFailed(e); rerender(); }
}

function download(name, body) {
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function setupTab() {
  const s = crm(), on = isConnected();
  const steps = (...items) => h('ol', { class: 'steps' }, ...items.map(x => h('li', {}, x)));
  const importCard = h('div', { class: 'card' }, t('h2', tr('Import contacts from a file')),
    t('p', tr('This works right away, with no setup. Contacts already here are not added twice, and your groups are kept.')),
    steps([tr('On a computer, open Google Contacts with the account your phone uses.'), ' ', ext(GOOGLE_CONTACTS_PAGE, tl('Google Contacts ↗'), '')], tr('Choose Export, then Google CSV.'), tr('Press the button below and choose that file. A .vcf file exported from the phone works too.')),
    h('button', { class: 'btn primary', onclick: importFile }, tl('Choose a contacts file…')));

  const clientId = h('input', { type: 'text', value: s.client_id, placeholder: '1234567890-abc….apps.googleusercontent.com', autocomplete: 'off', spellcheck: 'false' });
  const saveId = () => {
    const v = clientId.value.trim();
    if (v && !isClientId(v)) { toast(tr('This is not a client ID. It ends with .apps.googleusercontent.com. Never paste a client secret here.'), { error: true, ms: 7000 }); return; }
    if (saved(view.crm.setClientId(v))) rerender();
  };
  const web = /^https?:$/.test(location.protocol);
  const googleCard = h('div', { class: 'card' }, t('h2', tr('Connect Google (Tasks and Contacts)')),
    h('p', {}, h('span', { class: `badge ${on ? 'good' : 'muted-badge'}` }, on ? tr('Connected') : tr('Not connected')), ' ', tr('Appointments become Google Tasks, and contacts can be read straight from Google. Contacts in Google are never changed.')),
    ui.busy ? t('p', ui.busy, 'small') : null,
    h('div', { class: 'row' }, on
      ? [h('button', { class: 'btn primary', disabled: !!ui.busy, onclick: importGoogle }, tl('Read my Google Contacts')), ext(GOOGLE_TASKS_PAGE, tl('Google Tasks ↗'), 'btn'), h('button', { class: 'btn ghost', onclick: () => { disconnect(); rerender(); } }, tl('Disconnect'))]
      : h('button', { class: 'btn primary', disabled: !s.client_id || !web, onclick: () => { try { startSignIn(s.client_id); } catch (e) { googleFailed(e); } } }, tl('Connect Google'))),
    t('p', tr('Google Tasks keeps only the date, not the time. The time is written in the task title; for a reminder at an exact time, press Google Calendar on the appointment and save it there.'), 'small muted'),
    dailyCard(on),
    h('details', { open: !s.client_id }, h('summary', {}, tr('One-time setup (about 10 minutes)')),
      steps([tr('In Google Cloud, make a project and switch on two APIs: People API and Google Tasks API.'), ' ', ext(GOOGLE_CONSOLE_PAGE, tl('Google Cloud ↗'), '')],
        tr('In Google Auth Platform, set the audience to External and add your own Gmail as a test user.'),
        tr('Create a client: type Web application. Do not make or share a client secret.'),
        [tr('Under Authorised redirect URIs add exactly this address:'), ' ', h('code', {}, web ? redirectUri() : tr('(open the published site first)'))],
        tr('Paste the client ID here. It is not a password.')),
      field(tr('Client ID'), clientId), h('button', { class: 'btn', onclick: saveId }, tl('Save'))));

  const name = h('input', { type: 'text', maxlength: 40, placeholder: tr('New group name'), 'aria-label': tr('New group name') });
  const taken = v => s.groups.some(g => groupName(g).toLowerCase() === v.toLowerCase());
  const addGroup = () => {
    const v = name.value.trim();
    if (!v || taken(v)) { toast(v ? tr('This group already exists.') : tr('Please enter a group name.'), { error: true }); return; }
    if (saved(view.crm.addGroup(v))) rerender();
  };
  const groupsCard = h('div', { class: 'card' }, t('h2', tr('Groups')),
    ...s.groups.map(g => h('div', { class: 'crm-group' }, h('span', {}, groupName(g), h('span', { class: 'small muted' }, ` (${s.contacts.filter(c => c.group === g.id).length})`)),
      h('span', { class: 'row' }, h('button', { class: 'btn small ghost', onclick: () => renameGroup(g, taken) }, tl('Rename')), g.id === OTHERS ? null : h('button', { class: 'btn small ghost danger', onclick: () => removeGroup(g) }, tl('Delete'))))),
    h('div', { class: 'row crm-search' }, name, h('button', { class: 'btn', onclick: addGroup }, tl('+ Add group'))));

  const backupCard = h('div', { class: 'card' }, t('h2', tr('Backup, and moving between phone and computer')),
    t('p', tr('Contacts and records are kept in this browser on this device only: your phone and computer do not share them. Download a backup often; open it on the other device to join the two. Clearing browser data deletes everything here.')),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', disabled: !s.contacts.length, onclick: () => download(`kk-crm-${localNow().date}.json`, JSON.stringify(s)) }, tl('Download backup')),
      h('button', { class: 'btn', onclick: () => pickFile('.json,application/json', (_, source) => { const b = JSON.parse(source); if (b?.version !== 1 || !Array.isArray(b.contacts)) throw new Error('not a CRM backup'); if (saved(view.crm.restore(b))) rerender(); }) }, tl('Open a backup…')),
      h('button', { class: 'btn ghost danger', disabled: !s.contacts.length, onclick: clearAll }, tl('Delete all CRM data…'))),
    t('p', tr('The backup file holds names and phone numbers. Keep it private and never put it on GitHub.'), 'small muted'));
  return h('div', {}, importCard, rulesCard(), groupsCard, googleCard, backupCard);
}

function renameGroup(g, taken) {
  const input = h('input', { type: 'text', value: groupName(g), maxlength: 40 });
  modal(tr('Rename group'), field(tr('Name'), input), { actions: [{ label: tl('Save'), primary: true, onclick: () => {
    const v = input.value.trim();
    if (!v || (v !== groupName(g) && taken(v))) { toast(v ? tr('This group already exists.') : tr('Please enter a group name.'), { error: true }); return true; }
    if (v !== groupName(g)) saved(view.crm.renameGroup(g.id, v));
    rerender(); return false;
  } }] });
}
function removeGroup(g) {
  modal(tr('Delete the group {0}?', groupName(g)), t('p', tr('Its contacts are kept and move to Others.')), { actions: [{ label: tl('Delete'), danger: true, onclick: () => { saved(view.crm.deleteGroup(g.id)); if (ui.group === g.id) ui.group = ''; rerender(); } }] });
}
function clearAll() {
  const s = crm();
  modal(tr('Delete all CRM data?'), t('p', tr('This deletes {0} contact(s), {1} service record(s) and {2} appointment(s) from this browser. It cannot be undone. Download a backup first. Google is not changed.', s.contacts.length, s.records.length, s.appointments.length)), { actions: [{ label: tl('Delete all'), danger: true, onclick: () => { saved(view.crm.clear()); drafts.clear(); rerender(); } }] });
}
