// SPDX-License-Identifier: AGPL-3.0-only
// Offline tests for the provider layer: request/response translation with a fake fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAICompatClient, toOpenAIMessages, fromOpenAIResponse, makeLLM, AnthropicClient, GEMINI_BASE_URL } from '../src/llm.js';
import { generateReply, toolDefinitions } from '../src/bot.js';
import demo from '../tenants/demo.js';

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const r = responses.shift();
    if (typeof r === 'function') return r(url, init);
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

test('makeLLM: picks Gemini by default, Claude when only an Anthropic key is set, and explains missing config', () => {
  const g = makeLLM({ GEMINI_API_KEY: 'k' });
  assert.ok(g instanceof OpenAICompatClient);
  assert.equal(g.baseUrl, GEMINI_BASE_URL);
  assert.ok(makeLLM({ ANTHROPIC_API_KEY: 'k' }) instanceof AnthropicClient);
  const o = makeLLM({ LLM_PROVIDER: 'openai', LLM_BASE_URL: 'https://api.groq.com/openai/v1/', LLM_MODEL: 'm', LLM_API_KEY: 'k' });
  assert.equal(o.baseUrl, 'https://api.groq.com/openai/v1');
  assert.throws(() => makeLLM({}), /GEMINI_API_KEY/);
  assert.throws(() => makeLLM({ LLM_PROVIDER: 'openai' }), /LLM_BASE_URL/);
  assert.throws(() => makeLLM({ LLM_PROVIDER: 'nope', GEMINI_API_KEY: 'k' }), /Unknown/);
});

test('toOpenAIMessages: system, alternating turns, tool calls and results, inline images', async () => {
  const img = fakeFetch([() => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })]);
  const out = await toOpenAIMessages(
    [{ type: 'text', text: 'RULES', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'NOTE' }],
    [
      { role: 'user', content: [{ type: 'text', text: 'hm po' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'check ko po' }, { type: 'tool_use', id: 'c1', name: 'search_catalog', input: { query: 'mic' }, _raw: { id: 'c1', type: 'function', function: { name: 'search_catalog', arguments: '{"query":"mic"}' }, extra_content: { google: { thought_signature: 'SIG' } } } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{"results":[]}' }] },
      { role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://cdn.fb/x.png' } }, { type: 'text', text: 'eto po' }] },
    ],
    { fetchImpl: img },
  );
  assert.deepEqual(out[0], { role: 'system', content: 'RULES\n\nNOTE' });
  assert.deepEqual(out[1], { role: 'user', content: 'hm po' });
  assert.equal(out[2].role, 'assistant');
  assert.equal(out[2].tool_calls[0].extra_content.google.thought_signature, 'SIG', 'provider extras are echoed back');
  assert.deepEqual(out[3], { role: 'tool', tool_call_id: 'c1', content: '{"results":[]}' });
  assert.equal(out[4].content[0].image_url.url, 'data:image/png;base64,AQID');
  assert.equal(out[4].content[1].text, 'eto po');
});

test('toOpenAIMessages: an image that cannot be downloaded becomes a note, not a crash', async () => {
  const img = fakeFetch([() => new Response('nope', { status: 403 })]);
  const out = await toOpenAIMessages([], [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://x' } }] }], { fetchImpl: img });
  assert.match(out[0].content, /could not be loaded/);
});

test('fromOpenAIResponse: text, tool calls, bad JSON arguments', () => {
  const r = fromOpenAIResponse({ choices: [{ message: { content: 'Sige po', tool_calls: [
    { id: 'a', type: 'function', function: { name: 'handoff_to_human', arguments: '{"reason":"galit"}' } },
    { type: 'function', function: { name: 'mark_payment_proof', arguments: '{oops' } },
  ] } }] });
  assert.equal(r.stop_reason, 'tool_use');
  assert.equal(r.content[0].text, 'Sige po');
  assert.deepEqual(r.content[1].input, { reason: 'galit' });
  assert.deepEqual(r.content[2].input, {});
  assert.ok(r.content[2].id, 'missing ids are filled in');
  assert.equal(fromOpenAIResponse({ choices: [{ message: { content: 'ok po' } }] }).stop_reason, 'end_turn');
  assert.throws(() => fromOpenAIResponse({ error: 'x' }), /no choices/);
});

test('OpenAICompatClient: full tool round trip through generateReply', async () => {
  const f = fakeFetch([
    { choices: [{ message: { content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'handoff_to_human', arguments: '{"reason":"wants owner"}' } }] } }] },
    { choices: [{ message: { content: 'Sige po, tatawagin ko po si Ma\'am Lorna.' } }] },
  ]);
  const llm = new OpenAICompatClient({ apiKey: 'K', baseUrl: GEMINI_BASE_URL, model: 'gemini-flash-latest', fetchImpl: f, maxTokensFloor: 4096 });
  let handed = null;
  const r = await generateReply({
    tenant: demo, conv: { bot_replied: 0, first_name: 'Ana' },
    history: [{ role: 'user', text: 'pwede makausap owner?' }], llm,
    actions: { handoff: async (i) => { handed = i; return { ok: true }; } },
  });
  assert.equal(handed.reason, 'wants owner');
  assert.match(r.text, /Lorna/);
  const [first, second] = f.calls;
  assert.equal(first.url, `${GEMINI_BASE_URL}/chat/completions`);
  assert.equal(first.init.headers.authorization, 'Bearer K');
  assert.equal(first.body.max_tokens, 4096);
  assert.equal(first.body.tools.length, toolDefinitions(demo).length);
  assert.equal(second.body.messages.at(-1).role, 'tool');
  assert.equal(second.body.messages.at(-1).tool_call_id, 't1');
});

test('OpenAICompatClient: API errors carry the status (so the bot falls back politely)', async () => {
  const f = fakeFetch([() => new Response('{"error":"quota"}', { status: 429 })]);
  const llm = new OpenAICompatClient({ apiKey: 'K', baseUrl: 'https://x', model: 'm', fetchImpl: f });
  await assert.rejects(llm.create({ system: [], messages: [{ role: 'user', content: 'hi' }] }), (e) => e.status === 429);
});

test('tool schemas avoid union types so every provider accepts them', () => {
  const json = JSON.stringify(toolDefinitions({ ...demo, catalog: new Array(300).fill({ name: 'x' }) }));
  assert.ok(!/"type":\[/.test(json));
});

test('OpenAICompatClient: busy or rate-limited model falls through to the next one', async () => {
  const f = fakeFetch([
    () => new Response('{"error":"high demand"}', { status: 503 }),
    () => new Response('{"error":"quota"}', { status: 429 }),
    { choices: [{ message: { content: 'Hello po!' } }] },
  ]);
  const llm = new OpenAICompatClient({ apiKey: 'K', baseUrl: 'https://x', model: 'a', fallbackModels: ['b', 'a', 'c'], fetchImpl: f });
  const r = await llm.create({ system: [], messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.content[0].text, 'Hello po!');
  assert.deepEqual(f.calls.map((c) => c.body.model), ['a', 'b', 'c']);
});

test('OpenAICompatClient: a bad request is not retried on other models', async () => {
  const f = fakeFetch([() => new Response('{"error":"bad"}', { status: 400 })]);
  const llm = new OpenAICompatClient({ apiKey: 'K', baseUrl: 'https://x', model: 'a', fallbackModels: ['b'], fetchImpl: f });
  await assert.rejects(llm.create({ system: [], messages: [{ role: 'user', content: 'hi' }] }), (e) => e.status === 400);
  assert.equal(f.calls.length, 1);
});

test('makeLLM: Gemini gets fallback models by default, overridable', () => {
  assert.deepEqual(makeLLM({ GEMINI_API_KEY: 'k' }).fallbackModels, ['gemini-2.5-flash-lite', 'gemini-flash-latest']);
  assert.deepEqual(makeLLM({ GEMINI_API_KEY: 'k', LLM_FALLBACK_MODELS: '' }).fallbackModels, []);
  assert.equal(makeLLM({ GEMINI_API_KEY: 'k', LLM_MODEL: 'x' }).model, 'x');
});
