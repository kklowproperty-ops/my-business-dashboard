// CRM: importing contacts, groups, service records, appointments and the Google requests.
// Every person here is invented. Google is replaced by a stand-in; no request leaves the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import ZH from '../src/i18n/zh.js';
import { memoryStorage, createStateStore, PREFIX } from '../src/storage/local-state.js';
import { RULE_GROUPS, applyRules, nameHas, DEFAULT_GROUPS, RECORD_KINDS, blankCrm, cleanCrm, phoneKey, guessGroup, contactsFromCsv, contactsFromVcf, contactsFromFile, contactsFromPeople, mergeImport, mergeBackup, appointmentState, isDue, remindDate, isClientId } from '../src/crm/model.js';
import { createCrmStore } from '../src/crm/store.js';
import { readReturn, signInUrl, redirectUri, taskBody, calendarLink, whatsappLink, saveTask, deleteTask, fetchContacts, TASKS_SCOPE, CONTACTS_SCOPE } from '../src/crm/google.js';

const CSV = `First Name,Middle Name,Last Name,Organization Name,Notes,Labels,E-mail 1 - Label,E-mail 1 - Value,Phone 1 - Label,Phone 1 - Value,Phone 2 - Label,Phone 2 - Value
Demo,,Aminah,,"Likes, corner lots",Potential customer ::: * myContacts,,aminah@example.com,Mobile,012-000 0001,Work,+60 7-000 0002 ::: 07-000 0003
虚构,,陈先生,虚构装修公司,,* myContacts,,,Mobile,+60120000004,,
Demo Ben IQI,,,,,* myContacts,,,Mobile,0120000005,,
,,,,,,,,,,,
`;
const who = (c, name) => c.find(x => x.name === name);
const filled = () => { const s = createCrmStore(memoryStorage()); s.importContacts(contactsFromCsv(CSV).contacts); return s; };
const appt = { id: 'a1', contact_id: 'c1', title: 'View unit', date: '2030-03-01', time: '15:30', place: 'Demo Road', remind_days: 1, done: false, google_task_id: '' };
const person = { name: 'Demo Aminah', phones: ['012-000 0001'] };

test('a Google Contacts CSV is read: names, several phones, labels, quoted notes', () => {
  const { contacts, error } = contactsFromCsv(CSV);
  assert.equal(error, '');
  assert.equal(contacts.length, 3);
  assert.deepEqual(contacts[0], { name: 'Demo Aminah', phones: ['012-000 0001', '+60 7-000 0002', '07-000 0003'], email: 'aminah@example.com', company: '', labels: ['Potential customer'], note: 'Likes, corner lots', google_id: '' });
  assert.equal(contactsFromCsv('Name,Given Name,Group Membership,Phone 1 - Value\nDemo Old,Demo Old,* myContacts ::: Agent,0120000009').contacts[0].labels[0], 'Agent', 'the older export layout');
  assert.equal(contactsFromCsv('a,b\n1,2').error, 'columns');
});

test('a phone .vcf is read, with encoded Chinese names and folded lines', () => {
  const vcf = 'BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E6=9D=8E;=E8=99=9A=\r\n=E6=9E=84;;;\r\nTEL;CELL:0120000006\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Demo Long\r\n  Name\r\nitem1.TEL;TYPE=CELL:+60 12-000 0007\r\nORG:Demo Realty;Team\r\nNOTE:a\\, b\r\nEND:VCARD\r\n';
  const { contacts } = contactsFromVcf(vcf);
  assert.equal(contacts[0].name, '虚构 李');
  assert.deepEqual([contacts[1].name, contacts[1].phones[0], contacts[1].company, contacts[1].note], ['Demo Long Name', '+60 12-000 0007', 'Demo Realty', 'a, b']);
  assert.equal(contactsFromFile('x.vcf', vcf).contacts.length, 2);
  assert.equal(contactsFromVcf('').error, 'empty');
});

test('phone numbers are compared with the Malaysian country code', () => {
  for (const p of ['012-345 6789', '+60 12-345 6789', '0060123456789', '60123456789']) assert.equal(phoneKey(p), '60123456789');
  assert.equal(phoneKey('+65 9123 4567'), '6591234567');
  assert.equal(phoneKey('999'), '');
  assert.equal(whatsappLink('012-345 6789'), 'https://wa.me/60123456789');
  assert.equal(whatsappLink(''), '');
});

test('groups are suggested from labels and words, and wait to be checked', () => {
  const c = filled().read().contacts;
  assert.equal(who(c, 'Demo Aminah').group, 'potential');
  assert.equal(who(c, '虚构 陈先生').group, 'contractor');
  assert.equal(who(c, 'Demo Ben IQI').group, 'iqi');
  assert.deepEqual(c.map(x => x.sorted), [false, false, true], 'a guess waits to be checked; a name rule does not');
  const g = blankCrm().groups;
  const guess = (name, labels = []) => guessGroup({ name, company: '', labels }, g);
  assert.equal(guess('Ren Wei'), 'others', 'a name is not an agent number');
  assert.equal(guess('Demo REN 12345'), 'agent');
  assert.equal(guess('潜在客户 张'), 'potential');
  assert.equal(guessGroup({ name: 'X', company: '', labels: ['Banker'] }, [...g, { id: 'g-1', name: 'Banker' }]), 'g-1', 'a group added later');
});

test('importing again adds nobody twice and keeps the groups chosen by hand', () => {
  const s = filled();
  const id = who(s.read().contacts, 'Demo Ben IQI').id;
  s.setGroup([id], 'customer');
  const r = s.importContacts(contactsFromCsv(CSV).contacts);
  assert.deepEqual([r.added, r.updated, r.same], [0, 0, 3]);
  assert.deepEqual([s.contact(id).group, s.contact(id).sorted], ['customer', true]);
  // The same person read from Google joins up, and a later rename at Google follows.
  const fromGoogle = name => contactsFromPeople([{ resourceName: 'people/1', names: [{ displayName: name }], phoneNumbers: [{ value: '0120000005', canonicalForm: '+60120000005' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/9' } }] }], new Map([['contactGroups/9', 'Agent']]));
  assert.equal(s.importContacts(fromGoogle('Demo Ben IQI')).added, 0);
  assert.equal(s.importContacts(fromGoogle('Demo Benjamin')).added, 0);
  assert.deepEqual([s.contact(id).name, s.contact(id).group, s.contact(id).labels], ['Demo Benjamin', 'customer', ['Agent']]);
});

test('name rules sort the contacts already here, in the order of the list', () => {
  const person = (id, name, group = 'others', sorted = false) => ({ id, name, phones: [], email: '', company: '', labels: [], group, sorted });
  const crm = cleanCrm({ version: 1, groups: [{ id: 'customer', name: '' }, { id: 'agent', name: '' }, { id: 'iqi', name: '' }, { id: 'g-9', name: 'wtb' }, { id: 'others', name: '' }], records: [], appointments: [], contacts: [
    person('a', 'KK0 Demo'), person('b', 'Demo kk5 WTB'), person('c', 'Demo WTB', 'customer', true), person('d', '虚构WTR'), person('e', 'WTL Demo'), person('f', 'WTS Demo'),
    person('g', 'Demo mortgage'), person('h', 'Agent Demo'), person('i', 'Demo IQI'), person('j', 'Demo Management'), person('k', 'Fariqi Demo', 'customer'), person('l', 'KK6 Demo')] });
  const r = applyRules(crm);
  const of = Object.fromEntries(r.crm.contacts.map(c => [c.id, c.group]));
  assert.deepEqual(of, { a: 'auction', b: 'auction', c: 'g-9', d: 'wtr', e: 'wtl', f: 'wts', g: 'mortgage', h: 'agent', i: 'iqi', j: 'management', k: 'customer', l: 'others' });
  assert.deepEqual([r.changed, r.byHand, r.several], [10, 1, [{ name: 'Demo kk5 WTB', group: 'auction' }]]);
  assert.equal(r.crm.groups.at(-1).id, 'others');
  assert.equal(r.crm.groups.filter(g => g.id === 'wtb').length, 0, 'the WTB group made by hand is used');
  const again = cleanCrm(JSON.parse(JSON.stringify(r.crm)));
  assert.deepEqual(again.contacts.map(c => c.group), Object.values(of), 'the new groups survive saving');
  assert.equal(applyRules(again).changed, 0);
  assert.equal(nameHas('Siqi', 'IQI'), false);
  const s = createCrmStore(memoryStorage());
  s.importContacts([{ name: 'WTS Demo New', phones: ['0120000011'], email: '' }]);
  assert.deepEqual([s.read().contacts[0].group, s.read().contacts[0].sorted], ['wts', true], 'new imports follow the rules');
  s.setRules([]); assert.deepEqual(s.read().rules, [], 'an empty list stays empty');
});

test('two people who share an office phone stay two people', () => {
  const r = mergeImport(blankCrm(), [{ name: 'Demo A', phones: ['070000000'], email: '' }, { name: 'Demo B', phones: ['070000000'], email: '' }]);
  assert.equal(r.added, 2);
});

test('groups can be added, renamed and deleted; contacts are never lost', () => {
  const s = filled();
  const g = s.addGroup('Banker');
  assert.equal(s.read().groups.at(-1).id, 'others', 'Others stays last');
  const id = s.read().contacts[0].id;
  s.setGroup([id], g); s.renameGroup(g, 'Bank officer');
  assert.equal(s.read().groups.find(x => x.id === g).name, 'Bank officer');
  s.deleteGroup(g);
  assert.deepEqual([s.contact(id).group, s.contact(id).sorted], ['others', false]);
  assert.equal(s.deleteGroup('others'), false);
});

test('a service record and its appointment are saved together, and go with the contact', () => {
  const s = filled();
  const id = s.read().contacts[0].id;
  const r = s.saveRecord({ contact_id: id, date: '2030-02-01', time: '10:00', kind: 'Call', text: 'Wants a corner lot' }, { title: 'View unit', date: '2030-03-01', time: '15:30', place: '', remind_days: 1 });
  assert.equal(r.appointment.record_id, r.record.id);
  s.deleteRecord(r.record.id);
  assert.equal(s.read().appointments.length, 1);
  s.deleteContact(id);
  assert.deepEqual([s.read().records.length, s.read().appointments.length, s.read().contacts.length], [0, 0, 2]);
});

test('reminders: the reminder day, today, and times already past', () => {
  const at = (date, time) => ({ date, time });
  assert.equal(remindDate(appt), '2030-02-28');
  assert.equal(isDue(appt, at('2030-02-27', '09:00')), false);
  assert.equal(isDue(appt, at('2030-02-28', '09:00')), true);
  assert.equal(appointmentState(appt, at('2030-03-01', '15:00')), 'today');
  assert.equal(appointmentState(appt, at('2030-03-01', '15:31')), 'overdue');
  assert.equal(appointmentState({ ...appt, time: '' }, at('2030-03-01', '23:00')), 'today');
  assert.equal(isDue({ ...appt, done: true }, at('2030-03-05', '09:00')), false);
});

test('a backup joins two devices: newer wins, separate imports of one person become one', () => {
  const a = filled(), b = filled();
  const idA = who(a.read().contacts, 'Demo Aminah').id, idB = who(b.read().contacts, 'Demo Aminah').id;
  assert.notEqual(idA, idB);
  a.saveRecord({ contact_id: idA, date: '2030-01-01', kind: 'Call', text: 'from the phone' });
  b.saveRecord({ contact_id: idB, date: '2030-01-02', kind: 'Call', text: 'from the computer' }, { title: 'T', date: '2030-01-03', time: '', place: '', remind_days: 0 });
  assert.equal(a.restore(JSON.parse(JSON.stringify(b.read()))), true);
  const s = a.read();
  assert.equal(s.contacts.length, 3);
  assert.deepEqual(s.records.map(r => r.contact_id), [idA, idA]);
  assert.equal(s.appointments[0].contact_id, idA);
  a.restore(JSON.parse(JSON.stringify(b.read())));
  assert.equal(a.read().records.length, 2, 'opening it twice changes nothing');
  assert.deepEqual(mergeBackup(s, { nonsense: true }).contacts.length, 3);
});

test('stored CRM data is treated as untrusted; the Excel buttons leave it alone', () => {
  const bad = cleanCrm({ version: 1, groups: [{ id: 'x y', name: 'bad' }, { id: 'g1', name: 'Ok' }], contacts: [null, { id: 'c1', name: 5, phones: ['012'], group: 'gone', sorted: true }, { id: 'c2' }], records: [{ id: 'r1', contact_id: 'nobody', date: '2030-01-01' }, { id: 'r2', contact_id: 'c1', date: 'x' }], appointments: [{ id: 'a1', contact_id: 'c1', date: '2030-01-01', time: '99:99', remind_days: 500 }], client_id: 'javascript:alert(1)' });
  assert.deepEqual(bad.groups.map(g => g.id), ['g1', 'others']);
  assert.deepEqual([bad.contacts.length, bad.contacts[0].name, bad.contacts[0].group, bad.contacts[0].sorted], [1, '012', 'others', false]);
  assert.deepEqual([bad.records.length, bad.appointments[0].time, bad.appointments[0].remind_days, bad.client_id], [0, '', 0, '']);
  const storage = memoryStorage(), s = createCrmStore(storage), state = createStateStore(storage);
  s.importContacts(contactsFromCsv(CSV).contacts);
  assert.ok(storage.getItem(`${PREFIX}.crm`));
  state.resetBusiness('my-excel'); state.resetAll(); state.forgetWorkbook('my-excel');
  assert.equal(s.read().contacts.length, 3);
  const full = createCrmStore({ getItem: () => null, setItem: () => { throw new Error('full'); } });
  assert.equal(full.importContacts(contactsFromCsv(CSV).contacts), null, 'a full browser is reported');
});

test('Google sign-in: only an answer to this tab\'s own request is accepted', () => {
  const url = new URL(signInUrl({ clientId: 'id', redirect: 'https://example.test/site/', state: 's1' }));
  assert.deepEqual([url.origin, url.searchParams.get('response_type'), url.searchParams.get('state'), url.searchParams.get('scope')], ['https://accounts.google.com', 'token', 's1', `${CONTACTS_SCOPE} ${TASKS_SCOPE}`]);
  assert.equal(redirectUri({ origin: 'https://example.test', pathname: '/site/' }), 'https://example.test/site/');
  assert.equal(readReturn('#crm', 's1'), null);
  assert.deepEqual(readReturn('#state=s1&access_token=T&expires_in=3600&scope=a%20b', 's1', 0), { pass: { token: 'T', until: 3540000, scope: 'a b' } });
  assert.deepEqual(readReturn('#state=other&access_token=T', 's1'), { error: 'state' });
  assert.deepEqual(readReturn('#access_token=T', ''), { error: 'state' });
  assert.deepEqual(readReturn('#state=s1&error=access_denied', 's1'), { error: 'denied' });
  assert.equal(isClientId('1234567890-abcdefghij1234567890.apps.googleusercontent.com'), true);
  assert.equal(isClientId('GOCSPX-secret'), false);
});

test('Google Task and Calendar: the reminder day, the time in the title, one hour long', () => {
  assert.deepEqual(taskBody(appt, person), { title: '2030-03-01 15:30 · View unit · Demo Aminah', notes: '012-000 0001\nDemo Road', due: '2030-02-28T00:00:00.000Z', status: 'needsAction' });
  const dates = a => new URL(calendarLink(a, person)).searchParams.get('dates');
  assert.equal(dates(appt), '20300301T153000/20300301T163000');
  assert.equal(dates({ ...appt, time: '23:30' }), '20300301T233000/20300302T003000');
  assert.equal(dates({ ...appt, time: '' }), '20300301/20300302');
});

test('Google requests: create, update, make again, delete, page through contacts, report problems', async t => {
  const calls = [];
  let replies = [];
  const box = memoryStorage();
  const signIn = scope => box.setItem(`${PREFIX}.google.pass`, JSON.stringify({ token: 'T', until: Date.now() + 60000, scope }));
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push({ url, ...init }); const [status, body] = replies.shift(); return { ok: status < 300, status, json: async () => body }; });
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { value: box, configurable: true });
  t.after(() => (before ? Object.defineProperty(globalThis, 'sessionStorage', before) : delete globalThis.sessionStorage));
  const code = c => e => e.code === c;

  await assert.rejects(saveTask(appt, person), code('signin'));
  assert.equal(calls.length, 0, 'nothing is sent before signing in');
  signIn(CONTACTS_SCOPE);
  await assert.rejects(saveTask(appt, person), code('permission'));
  signIn(`${CONTACTS_SCOPE} ${TASKS_SCOPE}`);
  replies = [[200, { id: 'G1' }], [200, { id: 'G1' }], [404, {}], [200, { id: 'G2' }], [204, null], [404, {}]];
  assert.equal(await saveTask(appt, person), 'G1');
  assert.equal(await saveTask({ ...appt, google_task_id: 'G1', done: true }, person), 'G1');
  assert.equal(await saveTask({ ...appt, google_task_id: 'G1' }, person), 'G2', 'deleted at Google: made again');
  await deleteTask('G2'); await deleteTask('G2');
  assert.deepEqual(calls.map(c => c.method), ['POST', 'PATCH', 'PATCH', 'POST', 'DELETE', 'DELETE']);
  assert.ok(calls.every(c => c.url.startsWith('https://tasks.googleapis.com/tasks/v1/lists/@default/tasks') && c.headers.Authorization === 'Bearer T'));
  assert.equal(JSON.parse(calls[1].body).status, 'completed');

  replies = [[200, { contactGroups: [{ resourceName: 'contactGroups/9', name: 'Agent', groupType: 'USER_CONTACT_GROUP' }] }], [200, { connections: [{ resourceName: 'people/1' }], nextPageToken: 'p2' }], [200, { connections: [{ resourceName: 'people/2' }] }]];
  const r = await fetchContacts();
  assert.deepEqual([r.people.length, r.labels.get('contactGroups/9')], [2, 'Agent']);
  assert.match(calls.at(-1).url, /pageToken=p2/);

  replies = [[403, { error: { message: 'Google Tasks API has not been used in project 1' } }], [401, {}]];
  await assert.rejects(saveTask(appt, person), code('api_off'));
  await assert.rejects(saveTask(appt, person), code('signin'));
  assert.equal(box.getItem(`${PREFIX}.google.pass`), null, 'an expired pass is thrown away');
});

test('daily import: off until switched on, silent sign-in, deleted contacts stay away', () => {
  assert.deepEqual(blankCrm().daily, { on: false, account: '', tried: '', done: '' });
  assert.deepEqual(cleanCrm({ version: 1, daily: { on: 'yes', account: 'x', tried: 'soon', done: 5 } }).daily, blankCrm().daily);
  const q = o => new URL(signInUrl({ clientId: 'id', redirect: 'https://example.test/', state: 's', ...o })).searchParams;
  assert.deepEqual([q({}).get('prompt'), q({}).has('login_hint')], ['select_account', false]);
  assert.deepEqual([q({ silent: true, account: 'demo@example.com' }).get('prompt'), q({ silent: true, account: 'demo@example.com' }).get('login_hint')], ['none', 'demo@example.com']);
  assert.deepEqual(readReturn('#state=s1&error=interaction_required', 's1'), { error: 'google' });

  const s = filled(), list = contactsFromCsv(CSV).contacts;
  s.setDaily({ on: true, account: 'demo@example.com', tried: '2030-01-01' });
  s.deleteContact(who(s.read().contacts, 'Demo Aminah').id);
  const other = filled(); other.setDaily({ on: false, account: 'other@example.com' });
  s.setDaily({ done: '2030-01-01' });
  assert.equal(s.importContacts(list, { skipRemoved: true }).added, 0);
  assert.deepEqual(s.read().daily, { on: true, account: 'demo@example.com', tried: '2030-01-01', done: '2030-01-01' });
  assert.equal(s.importContacts(list).added, 1, 'a file chosen by hand brings them back');
  s.restore(other.read());
  assert.equal(s.read().daily.account, 'demo@example.com', 'a backup does not change this device\'s switch');
});

test('built-in group names and record types are translated', () => {
  assert.deepEqual([...DEFAULT_GROUPS.map(g => g[1]), ...RULE_GROUPS.map(g => g[1]), ...RECORD_KINDS].filter(k => !(k in ZH)), []);
});
