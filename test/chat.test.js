// "Ask AI": the tools Gemini calls must give the dashboard's own figures (checked against the
// answer keys through the practice workbooks), the conversation loop must send names as codes
// and show them as names, and a used-up quota must be reported as Google gave it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWorkbook, workbookScenario } from '../src/data/workbook.js';
import { runTool, calculate, describeData, extraTables, toolDeclarations, TOOL_DECLARATIONS } from '../src/briefs/chat-tools.js';
import { askChat, chatProblems, systemInstruction, chatNameCodes } from '../src/briefs/chat.js';
import { quotaInfo } from '../src/briefs/gemini.js';
import { createStateStore, memoryStorage, CHATS_KEPT, PREFIX } from '../src/storage/local-state.js';
import { setLocale } from '../src/i18n/i18n.js';

setLocale('en');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cents = n => Math.round(n * 100);
const rm = c => `RM ${Math.floor(c / 100).toLocaleString('en-US')}${c % 100 ? '.' + String(c % 100).padStart(2, '0') : ''}`;
async function open(file) {
  const b = readFileSync(path.join(root, 'data/templates', file));
  const { sheets, missing } = await readWorkbook(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  return workbookScenario({ fileName: file, loadedAt: '2026-09-24T06:00:00.000Z', sheets, missing });
}

for (const [file, business] of [['BetterSpace_B2C.xlsx', 'b2c'], ['BetterSpace_B2B.xlsx', 'b2b']]) {
  test(`${file}: the Ask AI tools give the answer-key figures`, async () => {
    const s = await open(file);
    const e = JSON.parse(readFileSync(path.join(root, 'test/expected', business, 'day1/expected_metrics.json'), 'utf8'));
    const ctx = { scenario: s };
    const month = runTool('query_records', { table: 'sales', op: 'sum', field: 'amount', date_from: `${s.reportingDate.slice(0, 7)}-01`, date_to: s.reportingDate }, ctx);
    assert.equal(month.result, rm(cents(e.august_order_value)));
    const all = runTool('query_records', { table: 'sales', op: 'sum', field: 'amount', date_to: s.reportingDate }, ctx);
    assert.equal(all.result, rm(cents(e.all_time_order_value)));
    const owed = runTool('query_records', { table: 'sales', op: 'sum', field: 'balance', date_to: s.reportingDate, filters: [{ field: 'balance', op: 'greater', value: '0' }] }, ctx);
    assert.equal(owed.rows_matched ? owed.result : 'RM 0', rm(cents(e.outstanding_balance)));
    const paid = runTool('query_records', { table: 'payments', op: 'sum', field: 'amount', date_to: s.reportingDate }, ctx);
    assert.equal(paid.result, rm(cents(e.all_time_cash_collected)));
    const byMonth = runTool('query_records', { table: 'sales', op: 'count', group_by: 'month' }, ctx);
    assert.deepEqual(byMonth.groups.map(g => g.key), [...byMonth.groups.map(g => g.key)].sort(), 'months in order');
    assert.match(runTool('dashboard_summary', {}, { ...ctx, tasks: [], calendar: [] }).summary, /Reporting date/);
    assert.match(describeData(s), /sales: \d+ rows/);
  });
}

test('query_records: bad input comes back as an error message, list is capped at 50 rows', async () => {
  const s = await open('BetterSpace_B2C.xlsx');
  const ctx = { scenario: s };
  assert.match(runTool('query_records', { table: 'orders', op: 'sum' }, ctx).error, /Unknown table/);
  assert.match(runTool('query_records', { table: 'sales', op: 'sum', field: 'profit' }, ctx).error, /needs a field/);
  assert.match(runTool('query_records', { table: 'sales', op: 'count', filters: [{ field: 'x', op: 'equals', value: '1' }] }, ctx).error, /Cannot filter/);
  assert.match(runTool('nope', {}, ctx).error, /no tool/);
  const list = runTool('query_records', { table: 'sales', op: 'list', limit: 500 }, ctx);
  assert.equal(list.rows.length, 50);
  assert.equal(list.rows[0].date >= list.rows[49].date, true, 'newest first');
});

test('calculate: exact arithmetic only, never code', () => {
  assert.deepEqual(calculate('(5200 - 4100) / 4100 * 100'), { expression: '(5200 - 4100) / 4100 * 100', result: 26.8293 });
  assert.equal(calculate('RM 1,234.50 + 2').result, 1236.5);
  assert.equal(calculate('-3 * -(2 + 1)').result, 9);
  for (const bad of ['alert(1)', 'constructor', '2 ** 3', '1 / 0', '(1 + 2', '1 2']) assert.ok(calculate(bad).error, bad);
});

// A fake Gemini: the first answer asks a tool, the second answers in text.
function fakeGemini(answers) {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push({ url, body: JSON.parse(init.body), headers: init.headers });
    const next = answers.shift();
    return { ok: next.status === undefined, status: next.status || 200, json: async () => next.json };
  };
  return { fetchImpl, bodies };
}

test('askChat: tool round trip, names sent as codes and shown as names, requests counted', async () => {
  const s = await open('BetterSpace_B2B.xlsx');
  const customer = s.records.customers.find(c => c.name && c.name !== c.id);
  const { fetchImpl, bodies } = fakeGemini([
    { json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'query_records', args: { table: 'customers', op: 'list', filters: [{ field: 'id', op: 'equals', value: customer.id }] } }, thoughtSignature: 'sig' }] } }] } },
    { json: { modelVersion: 'gemini-test', candidates: [{ content: { role: 'model', parts: [{ text: `**${customer.id}** has orders.` }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } } },
  ]);
  const reply = await askChat({ question: `How is ${customer.name} doing?`, key: 'test-key-000000000000000', scenario: s, fetchImpl, models: ['m1'] });
  assert.equal(reply.ok, true);
  assert.equal(reply.requests, 2);
  assert.equal(reply.model, 'gemini-test');
  assert.equal(reply.text, `${customer.name} (${customer.id}) has orders.`);
  assert.equal(reply.steps.length, 1);
  const sent = JSON.stringify(bodies.map(b => b.body));
  assert.equal(sent.includes(customer.name), false, 'the name never leaves the browser');
  assert.equal(bodies[0].headers['x-goog-api-key'], 'test-key-000000000000000');
  assert.equal(bodies[1].body.contents[1].parts[0].thoughtSignature, 'sig', "Gemini's own turn is sent back as it was");
  assert.ok(bodies[1].body.contents[2].parts[0].functionResponse.response.rows_matched >= 1);
  assert.deepEqual(reply.problems, []);
});

test('askChat: a used-up quota tries the next model and reports what Google said', async () => {
  const s = await open('BetterSpace_B2C.xlsx');
  const quota = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota', details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaDimensions: { model: 'gemini-x' }, quotaValue: '20' }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '41s' }] } };
  assert.deepEqual(quotaInfo(quota), { id: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', metric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', value: '20', model: 'gemini-x', retry: '41s', perDay: true });
  const { fetchImpl, bodies } = fakeGemini([{ status: 429, json: quota }, { status: 429, json: quota }]);
  const reply = await askChat({ question: 'Sales?', key: 'k'.repeat(30), scenario: s, fetchImpl, models: ['m1', 'm2'] });
  assert.equal(reply.ok, false);
  assert.equal(reply.kind, 'quota');
  assert.equal(reply.quota.value, '20');
  assert.equal(reply.requests, 2);
  assert.deepEqual(bodies.map(b => b.url.match(/models\/([^:]+)/)[1]), ['m1', 'm2']);
});

test('Ask AI asks Flash-Lite first and Flash only as the stand-in (measured 2026-12-02)', async () => {
  const s = await open('BetterSpace_B2C.xlsx');
  const urls = [];
  const fetchImpl = async url => { urls.push(url); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'Fine.' }] } }] }) }; };
  await askChat({ question: 'Hi', key: 'k'.repeat(30), scenario: s, fetchImpl });
  assert.match(urls[0], /models\/gemini-flash-lite-latest:generateContent$/);
});

test('askChat: a model that does not answer in time hands over to the next one', async () => {
  const s = await open('BetterSpace_B2C.xlsx');
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    if (url.includes('/m1:')) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'Fine.' }] } }] }) };
  };
  const reply = await askChat({ question: 'Hi', key: 'k'.repeat(30), scenario: s, fetchImpl, models: ['m1', 'm2'] });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.tried.map(t => `${t.model}:${t.kind}`), ['m1:timeout', 'm2:ok']);
});

test('chatProblems: figures from the tools pass, invented ones are listed', async () => {
  const s = await open('BetterSpace_B2C.xlsx');
  assert.deepEqual(chatProblems('From 2026-06-01 to 2026-08-30.', { scenario: s, tasks: [], calendar: [], steps: [] }), [], 'the data range Gemini was told about');
  assert.deepEqual(chatProblems('2026 年 8 月 1 日至 2026 年 8 月 30 日', { scenario: s, tasks: [], calendar: [], steps: [] }), [], 'Chinese dates with spaces');
  assert.deepEqual(chatProblems('本月（2026 年 8 月 1 日至 30 日）', { scenario: s, tasks: [], calendar: [], steps: [] }), [], 'a range that names its month once');
  const steps = [{ name: 'query_records', args: {}, result: { result: 'RM 25,650', rows_matched: 104 } }, { name: 'calculate', args: {}, result: { result: -13.4615 } }];
  assert.deepEqual(chatProblems('August: RM 25,650 from 104 orders, down 13.5% (2026-08-30).', { scenario: s, tasks: [], calendar: [], steps }), []);
  assert.deepEqual(chatProblems('About RM 31,000 next month.', { scenario: s, tasks: [], calendar: [], steps }), ['amount RM 31,000']);
});

test('the instructions ask for tools, not mental arithmetic, and carry no records', async () => {
  const s = await open('BetterSpace_B2C.xlsx');
  const text = systemInstruction({ scenario: s, locale: 'zh-CN' });
  assert.match(text, /never do arithmetic yourself/);
  assert.match(text, /Answer in Simplified Chinese/);
  for (const c of s.records.customers.slice(0, 20)) assert.equal(text.includes(c.name), false);
});

// A student's new kind of records, on top of a practice workbook (invented rows only).
async function withAppointments() {
  const s = await open('BetterSpace_B2C.xlsx');
  return { ...s, extraTables: {
    appointments: {
      label: 'Appointments', about: 'one row per booking',
      rows: [
        { id: 'A-001', date: '2026-08-02', client: 'Zara Lim', service: 'Consultation', fee: 15000, status: 'came' },
        { id: 'A-002', date: '2026-08-15', client: 'Zara Lim', service: 'Measuring', fee: 0, status: 'no-show' },
        { id: 'A-003', date: '2026-09-03', client: 'Hafiz Omar', service: 'Consultation', fee: 15000, status: 'booked' },
      ],
      date: 'date', money: ['fee'], names: ['client'],
    },
    notes_no_date: { label: 'Notes', rows: [{ topic: 'rent', words: 3 }] },
    sales: { label: 'Not allowed: replaces a built-in table', rows: [{ id: 'x' }] },
    'Bad Name': { rows: [{ a: 1 }] },
  } };
}

test('extra tables a student adds are read by Ask AI with no change to chat-tools.js', async () => {
  const s = await withAppointments();
  const ctx = { scenario: s };
  assert.deepEqual(Object.keys(extraTables(s)), ['appointments', 'notes_no_date'], 'malformed or built-in names are left out');
  assert.equal(runTool('query_records', { table: 'sales', op: 'count' }, ctx).rows_matched > 100, true, 'the built-in sales table is untouched');
  assert.equal(runTool('query_records', { table: 'appointments', op: 'sum', field: 'fee' }, ctx).result, 'RM 300');
  assert.deepEqual(runTool('query_records', { table: 'appointments', op: 'count', group_by: 'status' }, ctx).groups.map(g => `${g.key}:${g.value}`).sort(), ['booked:1', 'came:1', 'no-show:1']);
  assert.equal(runTool('query_records', { table: 'appointments', op: 'count', date_from: '2026-08-01', date_to: '2026-08-31' }, ctx).rows_matched, 2);
  assert.match(runTool('query_records', { table: 'notes_no_date', op: 'count', group_by: 'month' }, ctx).error, /no date field/);
  assert.match(describeData(s), /appointments \(Appointments: one row per booking\): 3 rows, date from 2026-08-02 to 2026-09-03/);
  const query = toolDeclarations(s).find(d => d.name === 'query_records');
  assert.deepEqual(query.parameters.properties.table.enum.slice(-2), ['appointments', 'notes_no_date']);
  assert.equal(TOOL_DECLARATIONS.find(d => d.name === 'query_records').parameters.properties.table.enum.includes('appointments'), false, 'the shared declaration is not changed');
});

test('names in extra tables are sent as codes and shown as names; their ids pass the number check', async () => {
  const s = await withAppointments();
  const codes = chatNameCodes(s);
  assert.equal(codes.get('Zara Lim'), 'A-001');
  assert.equal(codes.get('Hafiz Omar'), 'A-003');
  const { fetchImpl, bodies } = fakeGemini([
    { json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'query_records', args: { table: 'appointments', op: 'list' } } }] } }] } },
    { json: { candidates: [{ content: { role: 'model', parts: [{ text: 'A-003 is booked for 2026-09-03.' }] } }] } },
  ]);
  const reply = await askChat({ question: 'When is Hafiz Omar coming?', key: 'k'.repeat(30), scenario: s, fetchImpl, models: ['m1'] });
  assert.equal(reply.ok, true);
  const sent = JSON.stringify(bodies.map(b => b.body));
  assert.equal(sent.includes('Hafiz Omar') || sent.includes('Zara Lim'), false, 'no name leaves the browser');
  assert.match(sent, /appointments/, 'Gemini is told about the table');
  assert.equal(reply.text, 'Hafiz Omar (A-003) is booked for 2026-09-03.');
  assert.deepEqual(reply.problems, []);
});

test('conversations are kept per browser, cleaned, and capped', () => {
  const storage = memoryStorage();
  const store = createStateStore(storage);
  const turn = { question: 'Q', at: '2026-12-02T00:00:00Z', text: 'A', sent: 'A', model: 'm', requests: 2, ms: 1500, problems: [], steps: [{ name: 'calculate', args: '{}', result: '{"result":1}' }] };
  for (let i = 0; i < CHATS_KEPT + 5; i++) assert.equal(store.saveChat('my-excel', { id: `c${i}`, title: `T${i}`, at: '', turns: [turn] }), true);
  const list = store.chats('my-excel');
  assert.equal(list.length, CHATS_KEPT);
  assert.equal(list[0].id, `c${CHATS_KEPT + 4}`, 'newest first');
  assert.equal(store.saveChat('my-excel', { id: 'BAD ID', turns: [turn] }), false);
  storage.setItem(`${PREFIX}.chat.my-excel`, JSON.stringify({ version: 1, list: [{ id: 'x', turns: [{ question: 1 }] }, 'junk'] }));
  assert.deepEqual(store.chats('my-excel'), [], 'stored data is untrusted');
  store.saveChat('my-excel', { id: 'keep', turns: [turn] });
  store.deleteChat('my-excel', 'keep');
  assert.deepEqual(store.chats('my-excel'), []);
  store.saveChat('my-excel', { id: 'gone', turns: [turn] });
  store.forgetWorkbook('my-excel');
  assert.deepEqual(store.chats('my-excel'), [], '"Forget this file" removes the conversations');
});
