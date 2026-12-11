// "Ask AI": the tools Gemini may call while it answers a question. Gemini never sees the
// whole workbook and never does sums in its head: it asks these functions, which run here,
// in the browser, on the open workbook's records, and it answers from what they return.
// Pure functions: no DOM, no network (briefs/chat.js sends the requests through gemini.js).
//
// Money in the records is integer cents; tools return it as text like the dashboard
// shows it ("RM 1,234.50"), so an answer can only repeat amounts the code worked out.
//
// New kinds of records (appointments, expenses, ads, leads…) need no change here. Put them on
// the scenario and Ask AI can describe, filter, group and add them up like the built-in tables:
//   scenario.extraTables = {
//     appointments: {
//       label: 'Appointments',              // shown to Gemini
//       about: 'one row per booking',       // optional, what one row is
//       rows: [{ id: 'A1', date: '2026-12-01', customer_name: 'Mei', fee: 15000, status: 'booked' }],
//       date: 'date',                       // optional: the field that date_from / date_to / month use
//       money: ['fee'],                     // optional: fields in integer cents
//       names: ['customer_name'],           // optional: people's names, sent to Gemini as codes
//     },
//   };
// Table names are lower-case letters, digits and _, and cannot replace a built-in table.

import { baseMetrics } from '../core/scenario-tasks.js';
import { formatMoney } from '../core/metrics.js';
import { buildBriefInput } from './brief-input.js';

export const MAX_LIST_ROWS = 50;
const MAX_GROUPS = 60;

// The tables the tools read. Each row is a record plus a few joined fields (marked "joined").
const TABLES = {
  sales: { date: 'date', money: ['unit_price', 'amount', 'paid', 'balance'], fields: ['id', 'date', 'customer_id', 'customer_name', 'customer_type', 'owner', 'item_id', 'description', 'offering_type', 'quantity', 'unit_price', 'amount', 'paid', 'balance', 'channel', 'status', 'payment_due_date', 'promised_completion_date', 'actual_completion_date'] },
  payments: { date: 'date', money: ['amount'], fields: ['id', 'sale_id', 'date', 'amount', 'method', 'customer_id', 'customer_name', 'channel'] },
  customers: { date: 'created_date', money: ['order_value', 'balance'], fields: ['id', 'name', 'type', 'created_date', 'owner', 'next_follow_up_date', 'notes', 'order_count', 'order_value', 'balance', 'first_order_date', 'last_order_date'] },
  stock: { date: 'snapshot_date', money: [], fields: ['id', 'name', 'snapshot_date', 'on_hand', 'reserved', 'available', 'reorder_threshold', 'low'] },
};
export const TABLE_NAMES = Object.keys(TABLES);
const OPS = ['count', 'count_distinct', 'sum', 'average', 'min', 'max', 'list'];
const FILTER_OPS = ['equals', 'not_equals', 'contains', 'greater', 'less', 'at_least', 'at_most', 'is_blank', 'not_blank'];
const EXTRA_NAME = /^[a-z][a-z0-9_]{0,30}$/;
const MAX_EXTRA_TABLES = 20;

// The extra tables a scenario carries (see the top of this file), checked: a malformed one is
// left out rather than breaking the built-in tables. Cached per scenario object.
const extraCache = new WeakMap();
export function extraTables(scenario) {
  if (!scenario || typeof scenario !== 'object') return {};
  if (extraCache.has(scenario)) return extraCache.get(scenario);
  const out = {};
  const given = scenario.extraTables && typeof scenario.extraTables === 'object' ? scenario.extraTables : {};
  for (const [name, t] of Object.entries(given).slice(0, MAX_EXTRA_TABLES)) {
    if (!EXTRA_NAME.test(name) || TABLES[name] || !t || !Array.isArray(t.rows)) continue;
    const rows = t.rows.filter(r => r && typeof r === 'object' && !Array.isArray(r));
    const fields = Array.isArray(t.fields) && t.fields.length ? t.fields.map(String) : [...new Set(rows.slice(0, 200).flatMap(r => Object.keys(r)))];
    const list = v => (Array.isArray(v) ? v.map(String).filter(f => fields.includes(f)) : []);
    out[name] = {
      extra: true,
      label: String(t.label || name).slice(0, 60),
      about: String(t.about || '').slice(0, 200),
      date: typeof t.date === 'string' && fields.includes(t.date) ? t.date : '',
      money: list(t.money),
      names: list(t.names),
      fields,
      rows: rows.map(r => Object.fromEntries(fields.map(f => [f, r[f] ?? '']))),
    };
  }
  extraCache.set(scenario, out);
  return out;
}

// Every table Ask AI can read for this scenario: the built-in four, then the extra ones.
export function tablesFor(scenario) {
  return { ...TABLES, ...extraTables(scenario) };
}

// The tool declarations for this scenario: the table list includes its extra tables.
export function toolDeclarations(scenario) {
  const extras = extraTables(scenario);
  const names = Object.keys(extras);
  if (!names.length) return TOOL_DECLARATIONS;
  return TOOL_DECLARATIONS.map(d => {
    if (d.name !== 'query_records') return d;
    const table = d.parameters.properties.table;
    const more = names.map(n => `${n} = ${extras[n].label}${extras[n].about ? ` (${extras[n].about})` : ''}`).join('; ');
    return { ...d, parameters: { ...d.parameters, properties: { ...d.parameters.properties, table: { ...table, enum: [...TABLE_NAMES, ...names], description: `${table.description} ${more}.` } } } };
  });
}

// What Gemini is told it can call (Gemini's functionDeclarations format): the built-in tables.
export const TOOL_DECLARATIONS = [
  {
    name: 'dashboard_summary',
    description: 'The figures the dashboard shows for the reporting date (this month so far, the same days last month, cash collected, balances, overdue, stock warnings), the open task suggestions and the calendar for the next two weeks. Use it for "how is my business doing" and "what should I do" questions.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'query_records',
    description: 'Filters one table of the business records and calculates on it: count rows, count distinct values, sum / average / min / max of a field, optionally grouped (by a field, or by month or year of the table\'s date). With op "list" it returns the rows themselves (at most 50). Every figure in your answer must come from this or the other tools.',
    parameters: {
      type: 'OBJECT',
      properties: {
        table: { type: 'STRING', enum: TABLE_NAMES, description: 'sales = orders/jobs (amount is the order value; paid and balance are as of the reporting date); payments = money received; customers = accounts with their order totals; stock = products.' },
        op: { type: 'STRING', enum: OPS },
        field: { type: 'STRING', description: 'The field to sum / average / min / max / count distinct. Not needed for count and list.' },
        group_by: { type: 'STRING', description: 'Optional: a field name, or "month" / "year" of the table\'s date.' },
        date_from: { type: 'STRING', description: 'Optional YYYY-MM-DD, inclusive, on the table\'s date (sales.date, payments.date, customers.created_date, stock.snapshot_date; other tables as listed in the instructions).' },
        date_to: { type: 'STRING', description: 'Optional YYYY-MM-DD, inclusive.' },
        filters: {
          type: 'ARRAY',
          description: 'Optional conditions, all must hold.',
          items: { type: 'OBJECT', properties: { field: { type: 'STRING' }, op: { type: 'STRING', enum: FILTER_OPS }, value: { type: 'STRING' } }, required: ['field', 'op'] },
        },
        include_excluded: { type: 'BOOLEAN', description: 'sales only: also count orders whose status is "excluded" (cancelled). The dashboard leaves them out; default false.' },
        sort: { type: 'STRING', enum: ['value_desc', 'value_asc', 'key_asc', 'date_desc', 'date_asc'], description: 'Order of groups or listed rows.' },
        limit: { type: 'INTEGER', description: 'How many groups or rows to return (default 20, at most 50).' },
      },
      required: ['table', 'op'],
    },
  },
  {
    name: 'calculate',
    description: 'Exact arithmetic on numbers you got from the other tools: + - * / and brackets, e.g. "(5200 - 4100) / 4100 * 100" for a percentage change. Use it instead of working anything out yourself.',
    parameters: { type: 'OBJECT', properties: { expression: { type: 'STRING' } }, required: ['expression'] },
  },
];

// The tables as Gemini sees them in its instructions: fields, row counts and date range.
export function describeData(scenario) {
  const rows = tableRows(scenario, { includeExcluded: true });
  const lines = [];
  for (const [name, def] of Object.entries(tablesFor(scenario))) {
    const list = rows[name] || [];
    const what = def.extra ? ` (${def.label}${def.about ? `: ${def.about}` : ''})` : '';
    if (!list.length) { lines.push(`- ${name}${what}: no rows in this workbook.`); continue; }
    const dates = def.date ? list.map(r => r[def.date]).filter(d => typeof d === 'string' && d).sort() : [];
    const range = dates.length ? `, ${def.date} from ${dates[0]} to ${dates[dates.length - 1]}` : '';
    lines.push(`- ${name}${what}: ${list.length} rows${range}. Fields: ${def.fields.join(', ')}${def.money.length ? ` (money: ${def.money.join(', ')})` : ''}.`);
  }
  const values = (table, field) => [...new Set(rows[table].map(r => r[field]).filter(v => v !== '' && v !== null && v !== undefined))].slice(0, 12);
  const channels = values('sales', 'channel'), statuses = values('sales', 'status'), methods = values('payments', 'method');
  if (channels.length) lines.push(`Sales channels: ${channels.join(', ')}.`);
  if (statuses.length) lines.push(`Sales status values: ${statuses.join(', ')} (pending = not yet delivered/completed, done = completed, excluded = cancelled).`);
  if (methods.length) lines.push(`Payment methods: ${methods.join(', ')}.`);
  return lines.join('\n');
}

// Every table as plain rows, with the joined fields. Cached per scenario object.
const rowsCache = new WeakMap();
export function tableRows(scenario, { includeExcluded = false } = {}) {
  if (!rowsCache.has(scenario)) rowsCache.set(scenario, buildRows(scenario));
  const all = rowsCache.get(scenario);
  return includeExcluded ? all : { ...all, sales: all.sales.filter(s => s.status !== 'excluded') };
}

function buildRows(scenario) {
  const r = scenario.records;
  const rd = scenario.reportingDate;
  const customers = new Map((r.customers || []).map(c => [c.id, c]));
  const paid = new Map();
  for (const p of r.payments || []) if (p.date && p.date <= rd) paid.set(p.sale_id, (paid.get(p.sale_id) || 0) + p.amount);
  const sales = (r.sales || []).map(s => {
    const c = customers.get(s.customer_id);
    const settled = s.status === 'excluded' ? 0 : (paid.get(s.id) || 0);
    return { ...pick(s, ['id', 'date', 'customer_id', 'item_id', 'description', 'offering_type', 'quantity', 'unit_price', 'amount', 'channel', 'status', 'payment_due_date', 'promised_completion_date', 'actual_completion_date']),
      customer_name: c?.name || '', customer_type: c?.type || '', owner: c?.owner || '', paid: settled, balance: s.status === 'excluded' ? 0 : s.amount - settled };
  });
  const saleById = new Map(sales.map(s => [s.id, s]));
  const payments = (r.payments || []).map(p => ({ ...pick(p, ['id', 'sale_id', 'date', 'amount', 'method']), customer_id: saleById.get(p.sale_id)?.customer_id || '', customer_name: saleById.get(p.sale_id)?.customer_name || '', channel: saleById.get(p.sale_id)?.channel || '' }));
  const counted = sales.filter(s => s.status !== 'excluded' && s.date && s.date <= rd);
  const customerRows = (r.customers || []).map(c => {
    const mine = counted.filter(s => s.customer_id === c.id).map(s => s.date).sort();
    return { ...pick(c, ['id', 'name', 'type', 'created_date', 'owner', 'next_follow_up_date', 'notes']),
      order_count: mine.length,
      order_value: counted.filter(s => s.customer_id === c.id).reduce((a, s) => a + s.amount, 0),
      balance: counted.filter(s => s.customer_id === c.id).reduce((a, s) => a + Math.max(0, s.balance), 0),
      first_order_date: mine[0] || '', last_order_date: mine[mine.length - 1] || '' };
  });
  const stock = baseMetrics(scenario).stock.map(s => ({ ...pick(s, ['id', 'name', 'snapshot_date', 'on_hand', 'reserved', 'reorder_threshold']), available: s.available, low: !!s.low }));
  const extras = Object.fromEntries(Object.entries(extraTables(scenario)).map(([name, t]) => [name, t.rows]));
  return { ...extras, sales, payments, customers: customerRows, stock };
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) out[k] = obj[k] ?? '';
  return out;
}

// Runs one tool call. Returns a plain object (sent back to Gemini as the function's answer).
export function runTool(name, args, { scenario, tasks = [], calendar = [], locale = 'zh-CN' }) {
  try {
    if (name === 'dashboard_summary') {
      return { summary: buildBriefInput({ scenario, metrics: baseMetrics(scenario), tasks, calendar, language: locale === 'en' ? 'en' : 'zh-CN' }) };
    }
    if (name === 'query_records') return queryRecords(scenario, args || {});
    if (name === 'calculate') return calculate(String(args?.expression ?? ''));
    return { error: `There is no tool called ${name}.` };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}

const symbolOf = scenario => scenario.profile.business.currency_symbol || scenario.profile.business.currency || 'RM';

export function queryRecords(scenario, args) {
  const table = String(args.table || '');
  const all = tablesFor(scenario);
  const def = Object.hasOwn(all, table) ? all[table] : null;
  if (!def) return { error: `Unknown table "${table}". Use one of: ${Object.keys(all).join(', ')}.` };
  const op = OPS.includes(args.op) ? args.op : null;
  if (!op) return { error: `Unknown op "${args.op}". Use one of: ${OPS.join(', ')}.` };
  const known = new Set(def.fields);
  const field = args.field ? String(args.field) : '';
  if (['sum', 'average', 'min', 'max', 'count_distinct'].includes(op) && !known.has(field)) return { error: `"${op}" needs a field of ${table}: ${def.fields.join(', ')}.` };
  const groupBy = args.group_by ? String(args.group_by) : '';
  if (groupBy && !known.has(groupBy) && !['month', 'year'].includes(groupBy)) return { error: `Cannot group by "${groupBy}". Use a field of ${table}, or month / year.` };
  const isMoney = f => def.money.includes(f);
  const money = c => formatMoney(c, symbolOf(scenario));
  const show = (f, v) => (typeof v !== 'number' ? v : isMoney(f) ? money(Math.round(v)) : Math.round(v * 100) / 100);

  let rows = tableRows(scenario, { includeExcluded: table === 'sales' && args.include_excluded === true })[table];
  const applied = [];
  const from = isoArg(args.date_from), to = isoArg(args.date_to);
  if (!def.date && (from || to || ['month', 'year'].includes(groupBy))) return { error: `${table} has no date field, so date_from, date_to and month / year cannot be used. Filter on a field instead.` };
  if (from) { rows = rows.filter(r => r[def.date] && r[def.date] >= from); applied.push(`${def.date} >= ${from}`); }
  if (to) { rows = rows.filter(r => r[def.date] && r[def.date] <= to); applied.push(`${def.date} <= ${to}`); }
  for (const f of Array.isArray(args.filters) ? args.filters.slice(0, 8) : []) {
    const fname = String(f?.field || '');
    if (!known.has(fname)) return { error: `Cannot filter on "${fname}". Fields of ${table}: ${def.fields.join(', ')}.` };
    if (!FILTER_OPS.includes(f.op)) return { error: `Unknown filter op "${f.op}". Use one of: ${FILTER_OPS.join(', ')}.` };
    rows = rows.filter(r => matches(r[fname], f.op, f.value, isMoney(fname)));
    applied.push(`${fname} ${f.op}${f.value !== undefined && f.value !== '' ? ` ${f.value}` : ''}`);
  }
  if (table === 'sales' && args.include_excluded !== true) applied.push('status not excluded');
  const limit = Math.max(1, Math.min(MAX_LIST_ROWS, Number.isInteger(args.limit) ? args.limit : 20));
  const base = { table, filters_applied: applied.length ? applied : ['none'], rows_matched: rows.length };

  if (op === 'list') {
    const sorted = sortRows(rows, args.sort, def.date, field);
    const fields = def.fields;
    return { ...base, rows_returned: Math.min(limit, sorted.length), rows: sorted.slice(0, limit).map(r => Object.fromEntries(fields.map(f => [f, show(f, r[f])]))) };
  }

  const measure = list => aggregate(list, op, field);
  if (!groupBy) {
    const v = measure(rows);
    return { ...base, op, ...(field ? { field } : {}), result: v === null ? null : show(field, v) };
  }
  const groups = new Map();
  for (const r of rows) {
    const key = groupBy === 'month' ? String(r[def.date] || '').slice(0, 7) : groupBy === 'year' ? String(r[def.date] || '').slice(0, 4) : String(r[groupBy] ?? '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  let out = [...groups].map(([key, list]) => ({ key: key || '(blank)', value: measure(list), rows: list.length }));
  const sort = args.sort || (['month', 'year'].includes(groupBy) ? 'key_asc' : 'value_desc');
  out.sort((a, b) => (sort === 'value_asc' ? (a.value ?? 0) - (b.value ?? 0) : sort === 'key_asc' || sort === 'date_asc' ? a.key.localeCompare(b.key) : sort === 'date_desc' ? b.key.localeCompare(a.key) : (b.value ?? 0) - (a.value ?? 0)));
  const shown = out.slice(0, Math.min(limit, MAX_GROUPS));
  return { ...base, op, ...(field ? { field } : {}), group_by: groupBy, groups_total: out.length, groups: shown.map(g => ({ key: g.key, value: g.value === null ? null : show(field, g.value), rows: g.rows })) };
}

const isoArg = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : '');

function matches(value, op, wanted, isMoney) {
  const blank = value === '' || value === null || value === undefined;
  if (op === 'is_blank') return blank;
  if (op === 'not_blank') return !blank;
  const w = String(wanted ?? '').trim();
  if (['greater', 'less', 'at_least', 'at_most'].includes(op)) {
    if (blank) return false;
    if (typeof value === 'number') {
      const n = Number(w.replace(/[^\d.\-]/g, ''));
      if (!Number.isFinite(n)) return false;
      const target = isMoney ? Math.round(n * 100) : n;
      return op === 'greater' ? value > target : op === 'less' ? value < target : op === 'at_least' ? value >= target : value <= target;
    }
    const s = String(value);
    return op === 'greater' ? s > w : op === 'less' ? s < w : op === 'at_least' ? s >= w : s <= w; // dates as text
  }
  const s = String(value ?? '').toLowerCase(), t = w.toLowerCase();
  if (op === 'contains') return s.includes(t);
  const equal = typeof value === 'number' ? value === (isMoney ? Math.round(Number(w.replace(/[^\d.\-]/g, '')) * 100) : Number(w)) : s === t;
  return op === 'equals' ? equal : !equal;
}

function aggregate(list, op, field) {
  if (op === 'count') return list.length;
  if (op === 'count_distinct') return new Set(list.map(r => r[field]).filter(v => v !== '' && v !== null && v !== undefined)).size;
  const nums = list.map(r => r[field]).filter(v => typeof v === 'number');
  if (!nums.length) return null;
  if (op === 'sum') return nums.reduce((a, b) => a + b, 0);
  if (op === 'average') return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (op === 'min') return Math.min(...nums);
  if (op === 'max') return Math.max(...nums);
  return null;
}

function sortRows(rows, sort, dateField, field) {
  const list = rows.slice();
  if (sort === 'date_asc') list.sort((a, b) => String(a[dateField]).localeCompare(String(b[dateField])));
  else if (sort === 'value_desc' && field) list.sort((a, b) => (Number(b[field]) || 0) - (Number(a[field]) || 0));
  else if (sort === 'value_asc' && field) list.sort((a, b) => (Number(a[field]) || 0) - (Number(b[field]) || 0));
  else if (sort === 'key_asc') list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  else list.sort((a, b) => String(b[dateField]).localeCompare(String(a[dateField]))); // newest first
  return list;
}

// Exact arithmetic: numbers, + - * / and brackets only (no names, no code). "RM", spaces and
// thousands commas are ignored. Returns { expression, result } or { error }.
export function calculate(expression) {
  const src = String(expression).replace(/RM|,/gi, '').trim();
  if (!src || src.length > 300 || /[^\d.+\-*/()\s]/.test(src)) return { error: 'Use only numbers, + - * / and brackets.' };
  let i = 0;
  const peek = () => { while (src[i] === ' ') i++; return src[i]; };
  const number = () => {
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(src.slice(i));
    if (!m) throw new Error('number expected');
    i += m[0].length;
    return Number(m[0]);
  };
  const factor = () => {
    const c = peek();
    if (c === '-') { i++; return -factor(); }
    if (c === '+') { i++; return factor(); }
    if (c === '(') { i++; const v = sum(); if (peek() !== ')') throw new Error('missing )'); i++; return v; }
    return number();
  };
  const product = () => {
    let v = factor();
    for (let c = peek(); c === '*' || c === '/'; c = peek()) { i++; const r = factor(); if (c === '/' && r === 0) throw new Error('division by zero'); v = c === '*' ? v * r : v / r; }
    return v;
  };
  const sum = () => {
    let v = product();
    for (let c = peek(); c === '+' || c === '-'; c = peek()) { i++; const r = product(); v = c === '+' ? v + r : v - r; }
    return v;
  };
  try {
    const v = sum();
    if (peek() !== undefined) throw new Error(`unexpected "${src[i]}"`);
    if (!Number.isFinite(v)) throw new Error('not a number');
    return { expression: src, result: Math.round(v * 10000) / 10000 };
  } catch (e) {
    return { error: `Could not calculate: ${e.message}.` };
  }
}
