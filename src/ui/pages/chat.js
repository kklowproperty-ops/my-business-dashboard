// "Ask AI": ask Gemini questions about your own workbook, like a chat, with your own key
// (the same key as AI analysis). Gemini answers by asking the tools in briefs/chat-tools.js,
// which calculate on your records here; each answer shows the model, how many requests it
// took, how it was worked out, and the number check. Conversations are kept in this browser
// (storage/local-state.js); nothing is sent until you press Send.

import { h, t, add, toast, $ } from '../dom.js';
import { pageHead } from '../components.js';
import { view, scenario, allTasks, calendarItems } from '../view-state.js';
import { rerender } from '../router.js';
import { askChat } from '../../briefs/chat.js';
import { fmtTime } from './tasks.js';
import { tr, tl, getLocale } from '../../i18n/i18n.js';

// This visit only: the conversation on screen, a question being answered, the typed draft.
const state = { chatId: '', busy: null, draft: '', hide: true, unsaved: null };

const EXAMPLES = [
  'How much were my orders this month, and how does that compare with the same days last month?',
  'Which channel brings in the most order value? Show each channel.',
  'Which customers still owe me money, and how much?',
  'Which products are running low?',
  'Draft a short, friendly WhatsApp message reminding a customer about an unpaid balance.',
];

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function currentChat() {
  if (!state.chatId) return null;
  if (state.unsaved?.id === state.chatId) return state.unsaved;
  return view.store.chats(view.businessId).find(c => c.id === state.chatId) || null;
}

export function renderChat() {
  const root = h('div', {}, pageHead(tl('Ask AI')));
  const key = view.store.geminiKey();
  if (!key) {
    add(root, h('div', { class: 'card' },
      t('p', tr('Ask questions about your own Excel, like chatting with an AI: "How much did I sell this month?", "Who still owes me money?", "Write a reminder message". It uses your own free Gemini key, the same one as AI analysis.')),
      t('p', tr('Paste your Gemini key on the AI analysis page first.'), 'small ink2'),
      h('a', { href: '#brief', class: 'btn primary' }, tl('Open AI analysis'))));
    return root;
  }

  const chats = view.store.chats(view.businessId);
  const chat = currentChat();
  const list = h('div', { class: 'chat-list' },
    h('button', { type: 'button', class: 'btn small primary', disabled: !!state.busy, onclick: () => { state.chatId = ''; state.unsaved = null; rerender(); } }, tl('+ New conversation')),
    ...(chats.length ? chats.map(c => h('button', { type: 'button', class: `chat-item${c.id === state.chatId ? ' active' : ''}`, disabled: !!state.busy, title: c.title, onclick: () => { state.chatId = c.id; state.unsaved = null; rerender(); } },
      t('span', c.title, 'chat-item-title'), t('span', fmtTime(c.at), 'small muted'))) : [t('p', tr('Your conversations are kept here, in this browser.'), 'small muted')]));

  const thread = h('div', { class: 'chat-thread', 'aria-live': 'polite' });
  const turns = chat?.turns || [];
  if (!turns.length && !state.busy) {
    add(thread, h('div', { class: 'chat-empty' },
      t('p', tr('Ask about your orders, customers, payments and stock. Gemini works the numbers out with the dashboard\'s own calculations on your records, so every figure can be checked.'), 'ink2'),
      t('p', tr('Try one:'), 'small muted'),
      h('div', { class: 'chat-examples' }, ...EXAMPLES.map(q => h('button', { type: 'button', class: 'btn small ghost', onclick: () => { state.draft = tr(q); const box = $('#chat-input'); if (box) { box.value = state.draft; box.focus(); } } }, tr(q))))));
  }
  for (const turn of turns) add(thread, turnView(turn));
  if (state.busy && (state.busy.chatId === state.chatId || (!state.chatId && !state.busy.chatId))) {
    add(thread, h('div', { class: 'chat-q' }, state.busy.question),
      h('div', { class: 'chat-a pending' }, h('p', { id: 'chat-progress', class: 'small muted', role: 'status' }, state.busy.progress || tr('Waiting for Gemini…'))));
  }

  const input = h('textarea', { id: 'chat-input', rows: '3', class: 'chat-input', placeholder: tr('Ask a question about your business…'), 'aria-label': tr('Your question'), disabled: !!state.busy, oninput: e => { state.draft = e.target.value; },
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } } });
  input.value = state.draft;
  const sendBtn = h('button', { type: 'button', class: 'btn primary', disabled: !!state.busy, onclick: () => send() }, tl('Send'));
  const composer = h('div', { class: 'chat-composer' },
    input,
    h('div', { class: 'row' }, sendBtn,
      h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: state.hide, onchange: e => { state.hide = e.target.checked; } }), ' ', tr('Replace customer and staff names with codes')),
      chat && !state.busy ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => deleteChat(chat) }, tl('Delete this conversation')) : null),
    t('p', tr('Enter sends; Shift+Enter starts a new line. Each question is sent to Google\'s Gemini with your key; on the free plan Google may use what is sent to improve its products. Names are replaced by codes unless you untick the box; the figures themselves are sent.'), 'small muted'));

  add(root, h('div', { class: 'chat-layout' },
    h('aside', { class: 'card chat-side' }, t('h3', tr('Conversations')), list),
    h('section', { class: 'card chat-main' }, t('h3', chat?.title || tr('New conversation')), thread, composer)));
  return root;
}

function turnView(turn) {
  const q = h('div', { class: 'chat-q' }, turn.question);
  const meta = h('p', { class: 'small muted' },
    turn.error ? null : h('span', { class: 'badge info' }, tr('Live AI')), turn.error ? null : ' ',
    [turn.model, fmtTime(turn.at), tr('{0} request(s) to Google', turn.requests), tr('{0} s', Math.round(turn.ms / 100) / 10)].filter(Boolean).join(' · '));
  if (turn.error) return h('div', {}, q, h('div', { class: 'chat-a' }, h('div', { class: 'banner warning' }, t('p', turn.error, 'small')), meta, stepsView(turn.steps)));
  return h('div', {}, q, h('div', { class: 'chat-a' },
    h('div', { class: 'answer-text' }, turn.text),
    meta,
    turn.problems.length
      ? h('div', { class: 'banner warning' }, t('p', tr('Number check: these are not in your data or in what the tools worked out — check them on the dashboard: {0}', turn.problems.map(p => p.replace(/^(amount|percentage|date|month|number|unknown record) /, '')).slice(0, 12).join(', ')), 'small'))
      : t('p', tr('Number check: every amount, date, count and record ID in this answer comes from your data.'), 'small ok-line'),
    stepsView(turn.steps)));
}

const TOOL_NAMES = { dashboard_summary: 'Dashboard figures', query_records: 'Looked up the records', calculate: 'Calculated' };
function stepsView(steps) {
  if (!steps?.length) return null;
  return h('details', { class: 'chat-steps' }, h('summary', { class: 'small' }, tr('How it was worked out ({0} step(s))', steps.length)),
    h('ol', { class: 'small' }, ...steps.map(s => h('li', {}, t('b', tr(TOOL_NAMES[s.name] || s.name)), ' ', t('code', s.args === '{}' ? '' : s.args), h('pre', { class: 'facts' }, s.result)))));
}

function problemText(reply) {
  const q = reply.quota;
  const text = {
    key: () => tr('Google did not accept this key. Copy the whole key again from AI Studio, then delete the saved key on the AI analysis page and paste the new one.'),
    region: () => tr('Google says the Gemini API is not available where you are.'),
    quota: () => (q?.value
      ? tr('Google says the free quota is used up: {0} allows {1} request(s) {2}.', q.model || tr('this model'), q.value, q.perDay ? tr('per day') : tr('per minute'))
      : tr('Google says the free quota is used up for now.')),
    busy: () => tr('Gemini is busy right now. Try again in a minute.'),
    model: () => tr('Google could not find a Gemini model for this key. Try again later.'),
    blocked: () => tr('Gemini returned no answer for this question. Try asking it another way.'),
    network: () => tr('Could not reach Google. Check your internet connection.'),
    timeout: () => tr('Gemini took too long to answer. Try again.'),
    other: () => tr('Gemini could not answer this time. Try again later.'),
  };
  let out = (text[reply.kind] || text.other)();
  if (reply.kind === 'quota') {
    if (q?.retry) out += ' ' + tr('Google says to try again after {0}.', q.retry);
    out += ' ' + tr('You can also paste another key (for example from a paid Google project) on the AI analysis page.');
    const tried = (reply.tried || []).map(x => `${x.model}: ${x.quota?.id || x.kind}`).join('; ');
    if (tried) out += ` (${tried})`;
  }
  return out;
}

async function send() {
  const question = state.draft.trim();
  if (!question || state.busy) return;
  const s = scenario();
  if (!s?.ok) return;
  const chat = currentChat() || { id: newId(), title: question.slice(0, 60), at: '', turns: [] };
  state.busy = { chatId: state.chatId, question, progress: '' };
  state.draft = '';
  rerender();
  const reply = await askChat({
    question, history: chat.turns.filter(x => x.sent).map(x => ({ question: x.question, sent: x.sent })),
    key: view.store.geminiKey(), scenario: s, tasks: allTasks(), calendar: calendarItems(), locale: getLocale(), hide: state.hide,
    onStep: name => { state.busy.progress = tr('Gemini is checking your records: {0}…', tr(TOOL_NAMES[name] || name)); const p = $('#chat-progress'); if (p) p.textContent = state.busy.progress; },
  });
  const at = new Date().toISOString();
  const base = { question, at, model: reply.model || '', requests: reply.requests || 0, ms: reply.ms || 0, steps: (reply.steps || []).map(x => ({ name: x.name, args: JSON.stringify(x.args), result: JSON.stringify(x.result, null, 1) })) };
  const turn = reply.ok ? { ...base, text: reply.text, sent: reply.sent, problems: reply.problems } : { ...base, error: problemText(reply), problems: [] };
  const updated = { ...chat, at, turns: [...chat.turns, turn] };
  state.chatId = updated.id;
  state.busy = null;
  if (view.store.saveChat(view.businessId, updated)) state.unsaved = null;
  else { state.unsaved = updated; toast(tr('This browser could not save the conversation; it is kept until you leave the page.'), { error: true }); }
  if (view.page === 'chat') {
    rerender();
    const last = document.querySelector('.chat-thread > div:last-child');
    last?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }
  if (!reply.ok) state.draft = question; // to try again
  const box = $('#chat-input'); if (box) { box.value = state.draft; box.focus({ preventScroll: true }); }
}

function deleteChat(chat) {
  view.store.deleteChat(view.businessId, chat.id);
  state.chatId = ''; state.unsaved = null;
  toast(tr('The conversation was deleted from this browser.'));
  rerender();
}
