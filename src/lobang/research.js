// Get Lobang's two kinds of Gemini request, with the viewer's own key (through
// briefs/gemini.js, the only place that sends anything):
//  1. read one Word file's text into a list of auction units (fixed JSON shape, no search);
//  2. for one unit, search Google for comparable listings for sale and for rent.
// The figures are then worked out by analysis.js, not by Gemini.

import { askGeminiBody, GEMINI_MODELS } from '../briefs/gemini.js';
import { UNITS_SCHEMA, unitsPrompt, cleanUnits, priceInText, areaFromFile, researchPrompt, parseJsonAnswer, groundedHosts, analyseResearch } from './analysis.js';

// One search may take minutes. Less thinking makes it quicker and cheaper: Gemini only collects
// listings here, the figures are worked out in analysis.js.
export const SEARCH_TIMEOUT_MS = 240_000;

const userText = text => [{ role: 'user', parts: [{ text }] }];

// { ok: true, units, model } or { ok: false, kind, detail, quota? }.
export async function readUnits({ name, text }, key, fetchImpl) {
  const prompt = unitsPrompt(name, text);
  let reply = await askGeminiBody({ key, fetchImpl, body: { contents: userText(prompt), generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: UNITS_SCHEMA } } });
  // A model that refuses the fixed shape itself: ask once more for plain JSON.
  if (!reply.ok && reply.status === 400 && reply.kind === 'other') reply = await askGeminiBody({ key, fetchImpl, body: { contents: userText(`${prompt}\nAnswer with JSON only: {"units":[{...}]}`), generationConfig: { temperature: 0 } } });
  if (!reply.ok) return reply;
  const answer = parseJsonAnswer(reply.text);
  if (!answer) return { ok: false, kind: 'format', detail: 'the answer was not in the expected shape' };
  const units = cleanUnits(answer, name).map(u => {
    const area = areaFromFile(u.built_up_text, u.built_up, text);
    return { ...u, built_up: area.built_up, built_up_check: area.check, reserve_found: priceInText(u.reserve, text) };
  });
  return { ok: true, units, model: reply.model };
}

// { ok: true, model, sources, ...analyseResearch } or { ok: false, kind, detail, quota? }.
// Flash first; Flash-Lite when Flash is out of quota, busy or too slow. kind 'search_quota':
// the plan has no Google Search (the free plan has none for these models) or no balance is left.
export async function researchUnit(unit, key, fetchImpl, timeoutMs = SEARCH_TIMEOUT_MS) {
  let refused = false;
  let reply;
  for (const model of GEMINI_MODELS) {
    const ask = generationConfig => askGeminiBody({ key, models: [model], fetchImpl, timeoutMs, body: { contents: userText(researchPrompt(unit)), tools: [{ google_search: {} }], ...(generationConfig ? { generationConfig } : {}) } });
    reply = await ask({ thinkingConfig: { thinkingLevel: 'low' } });
    // A model that does not know the thinking setting: ask once without it.
    if (!reply.ok && reply.status === 400 && reply.kind === 'other') reply = await ask(null);
    if (reply.ok) break;
    if (reply.status === 402) return { ...reply, kind: 'search_quota' };
    if (reply.kind === 'quota') refused = true;
    if (!['model', 'quota', 'busy', 'timeout'].includes(reply.kind)) break;
  }
  if (!reply.ok) return refused && ['quota', 'model'].includes(reply.kind) ? { ...reply, kind: 'search_quota' } : reply;
  const answer = parseJsonAnswer(reply.text);
  if (!answer) return { ok: false, kind: 'format', detail: 'the answer was not in the expected shape' };
  const hosts = groundedHosts(reply.json);
  const chunks = reply.json?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  const sources = (Array.isArray(chunks) ? chunks : []).slice(0, 12)
    .map(c => ({ title: String(c?.web?.title || '').slice(0, 120), uri: String(c?.web?.uri || '').slice(0, 800) }))
    .filter(s => /^https:\/\//.test(s.uri));
  return { ok: true, model: reply.model, sources, searched: hosts.size > 0, ...analyseResearch(unit, answer, hosts) };
}
