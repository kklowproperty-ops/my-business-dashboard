// The CRM in this browser: one key, `<PREFIX>.crm`. It is separate from the Excel, so
// "Forget this file" and "Clear decisions and notes" leave contacts alone. Like the rest of
// the state it is unencrypted, per browser and per site, and never uploaded by the page.

import { PREFIX } from '../storage/local-state.js';
import { cleanCrm, OTHERS, newId, mergeImport, mergeBackup, applyRules, removedKeys, isClientId } from './model.js';

export function createCrmStore(storage, prefix = PREFIX) {
  const key = `${prefix}.crm`;
  let cache = { json: undefined, crm: null };
  function read() {
    let json = null;
    try { json = storage.getItem(key); } catch { /* blocked */ }
    if (cache.json !== json) {
      let raw = null;
      try { raw = JSON.parse(json || 'null'); } catch { /* unreadable */ }
      cache = { json, crm: cleanCrm(raw) };
    }
    return cache.crm;
  }
  // false when the browser refuses (storage full or blocked); nothing changes then.
  const write = crm => { try { storage.setItem(key, JSON.stringify(crm)); return true; } catch { return false; } };
  const stamp = row => { const now = new Date().toISOString(); return { ...row, created_at: row.created_at || now, updated_at: now }; };
  const put = (list, row) => (list.some(x => x.id === row.id) ? list.map(x => (x.id === row.id ? row : x)) : [...list, row]);

  return {
    read,
    contact: id => read().contacts.find(c => c.id === id) || null,
    saveContact(c) { const s = read(), row = stamp({ ...c, id: c.id || newId('c') }); return write({ ...s, contacts: put(s.contacts, row) }) ? row.id : ''; },
    // Choosing a group by hand marks the contact as sorted.
    setGroup(ids, group) {
      const s = read(), set = new Set(ids);
      return write({ ...s, contacts: s.contacts.map(c => (set.has(c.id) ? stamp({ ...c, group, sorted: true }) : c)) });
    },
    deleteContact(id) {
      const s = read(), others = x => x.contact_id !== id;
      const gone = s.contacts.filter(c => c.id === id).flatMap(removedKeys);
      return write({ ...s, removed: [...gone, ...s.removed], contacts: s.contacts.filter(c => c.id !== id), records: s.records.filter(others), appointments: s.appointments.filter(others) });
    },
    // A service record and its appointment are saved together or not at all.
    saveRecord(record, appointment = null) {
      const s = read(), row = stamp({ ...record, id: record.id || newId('r') });
      const appt = appointment ? stamp({ ...appointment, id: appointment.id || newId('a'), contact_id: row.contact_id, record_id: row.id }) : null;
      const ok = write({ ...s, records: put(s.records, row), appointments: appt ? put(s.appointments, appt) : s.appointments });
      return ok ? { record: row, appointment: appt } : null;
    },
    deleteRecord(id) { const s = read(); return write({ ...s, records: s.records.filter(r => r.id !== id) }); },
    saveAppointment(a) { const s = read(), row = stamp({ ...a, id: a.id || newId('a') }); return write({ ...s, appointments: put(s.appointments, row) }) ? row : null; },
    deleteAppointment(id) { const s = read(); return write({ ...s, appointments: s.appointments.filter(a => a.id !== id) }); },
    // New groups go before "Others".
    addGroup(name) {
      const s = read(), id = newId('g'), last = g => g.id === OTHERS;
      return write({ ...s, groups: [...s.groups.filter(g => !last(g)), { id, name }, ...s.groups.filter(last)] }) ? id : '';
    },
    renameGroup(id, name) { const s = read(); return write({ ...s, groups: s.groups.map(g => (g.id === id ? { ...g, name } : g)) }); },
    // The group's contacts move to Others and wait to be sorted again.
    deleteGroup(id) {
      if (id === OTHERS) return false;
      const s = read();
      return write({ ...s, groups: s.groups.filter(g => g.id !== id), rules: s.rules.filter(r => r.group !== id), contacts: s.contacts.map(c => (c.group === id ? stamp({ ...c, group: OTHERS, sorted: false }) : c)) });
    },
    // Puts every contact whose name fits a rule into that rule's group.
    applyRules() { const r = applyRules(read()); return write(r.crm) ? r : null; },
    setRules(rules) { return write({ ...read(), rules }); },
    setDaily(patch) { const s = read(); return write({ ...s, daily: { ...s.daily, ...patch } }); },
    importContacts(list, options) { const r = mergeImport(read(), list, options); return write(r.crm) ? r : null; },
    restore(backup) { return write(mergeBackup(read(), backup)); },
    setClientId(id) { return !id || isClientId(id) ? write({ ...read(), client_id: id }) : false; },
    clear() { try { storage.removeItem(key); return true; } catch { return false; } },
  };
}
