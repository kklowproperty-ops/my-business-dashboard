// Two copies of the dashboard on one GitHub account (name.github.io/shop-a/ and /shop-b/) share
// one browser storage. Each must keep its own Excel, decisions and conversations: a student made
// two sites from the template and every Excel opened in one appeared in the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { siteScope, prefixFor, BASE_PREFIX, PREFIX, adoptSharedSettings, createStateStore, memoryStorage } from '../src/storage/local-state.js';

const wb = name => ({ fileName: name, loadedAt: '2030-01-01T00:00:00.000Z', sheets: { Sales: [['sale_id'], ['S1']] } });

test('the site folder is part of the keys; the root and the tests keep the plain prefix', () => {
  assert.equal(siteScope({ pathname: '/shop-a/' }), '/shop-a/');
  assert.equal(siteScope({ pathname: '/shop-a/index.html' }), '/shop-a/');
  assert.equal(siteScope({ pathname: '/' }), '');
  assert.equal(siteScope({ pathname: '/index.html' }), '');
  assert.equal(siteScope(undefined), '');
  assert.equal(PREFIX, BASE_PREFIX, 'no location in the tests');
  assert.notEqual(prefixFor('/shop-a/'), prefixFor('/shop-b/'));
});

test('two sites on one address keep their own Excel, decisions, conversations and forgetting', () => {
  const storage = memoryStorage();
  const a = createStateStore(storage, prefixFor('/shop-a/'));
  const b = createStateStore(storage, prefixFor('/shop-b/'));
  assert.equal(a.saveWorkbook(wb('A.xlsx')), 'saved');
  assert.equal(b.workbook(), null, 'B does not see the Excel opened in A');
  b.saveWorkbook(wb('B.xlsx'));
  assert.equal(a.workbook().fileName, 'A.xlsx');
  assert.equal(b.workbook().fileName, 'B.xlsx');
  a.saveDecision('my-excel', { task_key: 'rule:S1', status: 'accepted' });
  assert.deepEqual(b.decisions('my-excel'), []);
  a.saveChat('my-excel', { id: 'c1', turns: [{ question: 'Q', text: 'A' }] });
  assert.deepEqual(b.chats('my-excel'), []);
  a.forgetWorkbook('my-excel');
  assert.equal(a.workbook(), null);
  assert.equal(b.workbook().fileName, 'B.xlsx', 'forgetting in A leaves B alone');
});

test('updating keeps the Gemini key and language, not the old shared Excel; forget clears that old copy', () => {
  const storage = memoryStorage();
  const old = createStateStore(storage, BASE_PREFIX); // what an earlier version wrote
  old.setGeminiKey('AIza-old-key-0000000000000');
  old.setPrefs({ locale: 'en' });
  old.saveWorkbook(wb('shared.xlsx'));
  const p = prefixFor('/shop-a/');
  assert.equal(adoptSharedSettings(storage, p), 2);
  assert.equal(adoptSharedSettings(storage, p), 0, 'only once');
  const a = createStateStore(storage, p);
  assert.equal(a.geminiKey(), 'AIza-old-key-0000000000000');
  assert.equal(a.prefs().locale, 'en');
  assert.equal(a.workbook(), null, 'the old shared Excel is not copied into a site');
  a.forgetWorkbook('my-excel');
  assert.equal(old.workbook(), null, '"Forget this file" also removes the old shared copy');
  assert.equal(old.geminiKey(), 'AIza-old-key-0000000000000', 'but not the key');
  assert.equal(adoptSharedSettings(storage, BASE_PREFIX), 0, 'nothing to do at the root');
});
