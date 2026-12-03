// SPDX-License-Identifier: AGPL-3.0-only
// LLM clients. Every client exposes the same create({ system, messages, tools, maxTokens })
// and returns { stop_reason: 'end_turn' | 'tool_use', content: [text | tool_use blocks] },
// so bot.js never needs to know which provider is behind it. No SDKs: runs on Cloudflare Workers as-is.

// ---------- Claude (paid, best quality) ----------
export class AnthropicClient {
  constructor({ apiKey, model = 'claude-haiku-5-5', fetchImpl = fetch, timeoutMs = 20000 }) {
    this.apiKey = apiKey;
    this.model = model;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async create({ system, messages, tools, maxTokens = 600 }) {
    const res = await this.fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: this.model, max_tokens: maxTokens, system, messages, tools }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw await apiError('Claude API', res);
    return res.json();
  }
}

// ---------- Any OpenAI-compatible API (Gemini free tier, Groq, OpenRouter, Cloudflare Workers AI, Ollama...) ----------
export class OpenAICompatClient {
  constructor({ apiKey, baseUrl, model, fallbackModels = [], fetchImpl = fetch, timeoutMs = 24000, extraBody = {}, inlineImages = true, maxTokensFloor = 0, now = Date.now }) {
    if (!baseUrl) throw new Error('OpenAICompatClient needs a baseUrl');
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.model = model;
    // Free tiers are often busy (503) or rate-limited (429) per model: try these next, in order.
    this.fallbackModels = fallbackModels.filter((m) => m && m !== model);
    this.now = now;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.extraBody = extraBody;
    this.inlineImages = inlineImages; // fetch Messenger image URLs and send them as data: URLs
    this.maxTokensFloor = maxTokensFloor; // thinking models count reasoning tokens against max_tokens
  }

  async create({ system, messages, tools, maxTokens = 600 }) {
    const base = {
      max_tokens: Math.max(maxTokens, this.maxTokensFloor),
      messages: await toOpenAIMessages(system, messages, { inlineImages: this.inlineImages, fetchImpl: this.fetch }),
      ...this.extraBody,
    };
    if (tools?.length) {
      base.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      base.tool_choice = 'auto';
    }
    const headers = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    // Whole call must fit in the Worker's time budget, so all attempts share one deadline.
    const deadline = this.now() + this.timeoutMs;
    const models = [this.model, ...this.fallbackModels];
    let lastErr;
    for (const model of models) {
      const left = deadline - this.now();
      if (left < 2000) break;
      try {
        const res = await this.fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST', headers, body: JSON.stringify({ model, ...base }), signal: AbortSignal.timeout(left),
        });
        if (res.ok) return fromOpenAIResponse(await res.json());
        lastErr = await apiError(`LLM API (${model})`, res);
      } catch (e) {
        lastErr = e;
        if (!isRetryable(e)) throw e;
        continue;
      }
      if (!isRetryable(lastErr)) throw lastErr;
    }
    throw lastErr || new Error('LLM API: out of time');
  }
}

// Busy, rate-limited, server error or timeout: worth trying the next model.
function isRetryable(e) {
  if (e?.status) return e.status === 429 || e.status >= 500;
  return e?.name === 'TimeoutError' || e?.name === 'AbortError' || e instanceof TypeError;
}

// Claude-style system + messages -> OpenAI chat messages.
export async function toOpenAIMessages(system, messages, { inlineImages = true, fetchImpl = fetch } = {}) {
  const sys = (Array.isArray(system) ? system.map((b) => b.text).join('\n\n') : system) || '';
  const out = sys ? [{ role: 'system', content: sys }] : [];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => b._raw || {
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
      });
      const msg = { role: 'assistant', content: text || null };
      if (calls.length) msg.tool_calls = calls;
      out.push(msg);
      continue;
    }
    // user turn: tool results become separate "tool" messages, the rest one user message
    for (const b of blocks.filter((x) => x.type === 'tool_result')) {
      out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) });
    }
    const parts = [];
    for (const b of blocks) {
      if (b.type === 'text') parts.push({ type: 'text', text: b.text });
      else if (b.type === 'image') {
        const url = b.source?.url;
        if (!url) continue;
        if (!inlineImages || url.startsWith('data:')) parts.push({ type: 'image_url', image_url: { url } });
        else {
          try {
            parts.push({ type: 'image_url', image_url: { url: await toDataUrl(url, fetchImpl) } });
          } catch {
            parts.push({ type: 'text', text: '[customer sent a photo that could not be loaded]' });
          }
        }
      }
    }
    if (parts.length) {
      const onlyText = parts.every((p) => p.type === 'text');
      out.push({ role: 'user', content: onlyText ? parts.map((p) => p.text).join('\n') : parts });
    }
  }
  return out;
}

async function toDataUrl(url, fetchImpl) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`image ${res.status}`);
  const type = (res.headers.get('content-type') || 'image/jpeg').split(';')[0];
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > 4_000_000) throw new Error('image too large');
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(bin)}`;
}

// OpenAI chat completion -> Claude-style response.
export function fromOpenAIResponse(json) {
  const choice = json.choices?.[0];
  if (!choice) throw new Error(`LLM API returned no choices: ${JSON.stringify(json).slice(0, 300)}`);
  const msg = choice.message || {};
  const content = [];
  const text = Array.isArray(msg.content) ? msg.content.map((p) => p.text || '').join('') : msg.content;
  if (text) content.push({ type: 'text', text });
  (msg.tool_calls || []).forEach((tc, i) => {
    let input = {};
    try { input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}; } catch { input = {}; }
    const id = tc.id || `call_${i}_${Date.now()}`;
    // _raw keeps provider extras (e.g. Gemini thought signatures) so they are echoed back unchanged.
    content.push({ type: 'tool_use', id, name: tc.function?.name, input, _raw: { ...tc, id } });
  });
  const hasTools = content.some((b) => b.type === 'tool_use');
  return { stop_reason: hasTools ? 'tool_use' : 'end_turn', content };
}

async function apiError(label, res) {
  const body = await res.text().catch(() => '');
  const err = new Error(`${label} ${res.status}: ${body.slice(0, 500)}`);
  err.status = res.status;
  return err;
}

// ---------- Pick a client from environment variables ----------
// LLM_PROVIDER = gemini (default, free tier) | openai (any OpenAI-compatible URL) | claude
export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const DEFAULT_GEMINI_FALLBACKS = 'gemini-2.5-flash-lite,gemini-flash-latest';

const splitList = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

export function makeLLM(env, fetchImpl = fetch) {
  const provider = (env.LLM_PROVIDER || (env.ANTHROPIC_API_KEY && !env.GEMINI_API_KEY ? 'claude' : 'gemini')).toLowerCase();
  if (provider === 'claude' || provider === 'anthropic') {
    if (!env.ANTHROPIC_API_KEY) throw new Error('LLM_PROVIDER=claude needs the ANTHROPIC_API_KEY secret');
    return new AnthropicClient({ apiKey: env.ANTHROPIC_API_KEY, model: env.LLM_MODEL || env.ANTHROPIC_MODEL || 'claude-haiku-5-5', fetchImpl });
  }
  if (provider === 'openai' || provider === 'openai-compatible') {
    if (!env.LLM_BASE_URL) throw new Error('LLM_PROVIDER=openai needs LLM_BASE_URL (and usually the LLM_API_KEY secret)');
    if (!env.LLM_MODEL) throw new Error('LLM_PROVIDER=openai needs LLM_MODEL');
    return new OpenAICompatClient({ apiKey: env.LLM_API_KEY, baseUrl: env.LLM_BASE_URL, model: env.LLM_MODEL, fallbackModels: splitList(env.LLM_FALLBACK_MODELS), fetchImpl });
  }
  if (provider === 'gemini') {
    if (!env.GEMINI_API_KEY) throw new Error('LLM_PROVIDER=gemini needs the GEMINI_API_KEY secret (free at aistudio.google.com)');
    return new OpenAICompatClient({
      apiKey: env.GEMINI_API_KEY, baseUrl: GEMINI_BASE_URL, model: env.LLM_MODEL || DEFAULT_GEMINI_MODEL, fetchImpl, maxTokensFloor: 4096,
      fallbackModels: splitList(env.LLM_FALLBACK_MODELS ?? DEFAULT_GEMINI_FALLBACKS),
      extraBody: env.LLM_REASONING_EFFORT ? { reasoning_effort: env.LLM_REASONING_EFFORT } : { reasoning_effort: 'low' },
    });
  }
  throw new Error(`Unknown LLM_PROVIDER "${provider}" (use gemini, openai or claude)`);
}
