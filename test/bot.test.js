// SPDX-License-Identifier: AGPL-3.0-only
// Offline tests: no network, no API key. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { parseWebhook, verifySignature, chunkText, BOT_METADATA } from '../src/messenger.js';
import { buildSystemPrompt } from '../src/prompt.js';
import { toClaudeMessages, searchCatalog, toolDefinitions, cleanForMessenger, CATALOG_IN_PROMPT_MAX } from '../src/bot.js';
import { handleEvent } from '../src/handler.js';
import { MemoryStore } from '../src/store.js';

const tenant = {
  slug: 'demo', pageId: 'P1', businessName: 'Demo Sounds', ownerName: "Ma'am Lita", humanPauseHours: 12,
  about: 'Speakers and amps.', hours: '9-6', location: { address: 'Quezon City' },
  catalog: [
    { name: 'Speaker 12in 300W', price: 3500, unit: 'pc', notes: '8 ohms' },
    { name: 'Wireless mic set', price: null, unit: 'set' },
  ],
  ordering: { kinds: ['order'], delivery: 'Pickup or delivery', payment: 'GCash 0917 000 0000 (L. Santos)', afterOrder: 'Owner confirms.' },
  faqs: [{ q: 'Warranty?', a: '7 days replacement.' }],
  extraRules: [],
};

// ---- fakes ----
function fakeLLM(script) {
  const calls = [];
  return {
    calls,
    async create(req) {
      calls.push(JSON.parse(JSON.stringify(req)));
      const next = script.shift();
      if (!next) return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sige po!' }] };
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(req) : next;
    },
  };
}
const say = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
const useTool = (name, input, id = 't1') => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });

function fakeMessenger(firstName = 'Ana') {
  return {
    sent: [], actions: [],
    async sendText(psid, text) { this.sent.push({ psid, text }); },
    async sendImage(psid, url) { this.sent.push({ psid, image: url }); },
    async senderAction(psid, a) { this.actions.push(a); },
    async getFirstName() { return firstName; },
  };
}
function fakeNotifier() { return { sent: [], async send(t, text) { this.sent.push(text); return true; } }; }

function setup({ script = [], firstName = 'Ana', debounceMs = 0 } = {}) {
  const d = {
    store: new MemoryStore(), llm: fakeLLM(script), messenger: fakeMessenger(firstName),
    notifier: fakeNotifier(), sleep: async () => {}, debounceMs,
  };
  return d;
}
let n = 0;
const msg = (text, extra = {}) => ({ kind: 'message', pageId: 'P1', psid: 'U1', mid: `m${++n}`, text, images: [], ...extra });
const systemNote = (call) => call.system.map((b) => b.text).join('\n');

// ---- Messenger adapter ----
test('parseWebhook: customer text, image, staff echo, bot echo, postback', () => {
  const body = {
    object: 'page',
    entry: [{
      id: 'P1',
      messaging: [
        { sender: { id: 'U1' }, recipient: { id: 'P1' }, message: { mid: 'a', text: 'hm po' } },
        { sender: { id: 'U1' }, recipient: { id: 'P1' }, message: { mid: 'b', attachments: [{ type: 'image', payload: { url: 'https://x/y.jpg' } }] } },
        { sender: { id: 'P1' }, recipient: { id: 'U1' }, message: { mid: 'c', text: 'Hello po', is_echo: true } },
        { sender: { id: 'P1' }, recipient: { id: 'U1' }, message: { mid: 'd', text: 'bot', is_echo: true, metadata: BOT_METADATA } },
        { sender: { id: 'U2' }, recipient: { id: 'P1' }, postback: { title: 'Get Started', payload: 'GET_STARTED' } },
      ],
    }],
  };
  const ev = parseWebhook(body);
  assert.equal(ev.length, 5);
  assert.deepEqual([ev[0].kind, ev[0].psid, ev[0].text], ['message', 'U1', 'hm po']);
  assert.deepEqual(ev[1].images, ['https://x/y.jpg']);
  assert.deepEqual([ev[2].kind, ev[2].psid, ev[2].fromBot], ['echo', 'U1', false]);
  assert.equal(ev[3].fromBot, true);
  assert.deepEqual([ev[4].kind, ev[4].psid, ev[4].text], ['message', 'U2', 'Get Started']);
  assert.deepEqual(parseWebhook({ object: 'instagram' }), []);
});

test('verifySignature accepts Meta HMAC and rejects tampering', async () => {
  const raw = '{"object":"page"}';
  const sig = 'sha256=' + createHmac('sha256', 'secret').update(raw).digest('hex');
  assert.equal(await verifySignature(raw, sig, 'secret'), true);
  assert.equal(await verifySignature(raw + ' ', sig, 'secret'), false);
  assert.equal(await verifySignature(raw, sig, 'other'), false);
  assert.equal(await verifySignature(raw, null, 'secret'), false);
});

test('chunkText keeps every part under Messenger 2000-char limit', () => {
  const long = ('Salamat po sa pag-order! '.repeat(200)).trim();
  const parts = chunkText(long);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 1900));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '));
});

// ---- prompt and message shaping ----
test('system prompt carries facts, quotes only listed prices, and the honesty rules', () => {
  const p = buildSystemPrompt(tenant);
  assert.match(p, /Speaker 12in 300W: ₱3,500 \/ pc/);
  assert.match(p, /Wireless mic set: price not for chat/);
  assert.match(p, /GCash 0917 000 0000/);
  assert.match(p, /bot ka ba/);
  assert.match(p, /Never claim to be human/);
  assert.match(p, /po/);
  const empty = buildSystemPrompt({ ...tenant, catalog: [] });
  assert.match(empty, /cannot quote any price/);
});

test('toClaudeMessages: starts with user, merges same-role turns, labels staff, keeps only newest photos', () => {
  const m = toClaudeMessages([
    { role: 'assistant', text: 'orphan' },
    { role: 'user', text: 'hi', images: ['https://old.jpg'] },
    { role: 'user', text: 'magkano po' },
    { role: 'assistant', text: 'Hello po' },
    { role: 'staff', text: 'Ako na po dito' },
    { role: 'user', text: 'eto po resibo', images: ['https://new.jpg'] },
  ]);
  assert.deepEqual(m.map((x) => x.role), ['user', 'assistant', 'user']);
  assert.equal(m[0].content.some((b) => b.type === 'image'), false, 'old photo becomes a note');
  assert.match(JSON.stringify(m[0].content), /customer sent 1 photo/);
  assert.match(JSON.stringify(m[1].content), /reply typed by the shop staff/);
  assert.equal(m[2].content[0].type, 'image');
  assert.equal(toClaudeMessages([{ role: 'user', text: 'x', images: ['u'] }], { includeImages: false })[0].content[0].type, 'text');
});

test('cleanForMessenger strips markdown Messenger cannot show', () => {
  assert.equal(cleanForMessenger('**Total:** ₱3,500\n- item'), 'Total: ₱3,500\n• item');
});

test('large catalogs switch to a search tool', () => {
  const big = { ...tenant, catalog: Array.from({ length: CATALOG_IN_PROMPT_MAX + 1 }, (_, i) => ({ name: `Item ${i}`, price: i })) };
  big.catalog.push({ name: 'Subwoofer 18in', price: 9000, notes: '1000W' });
  assert.ok(toolDefinitions(big).some((t) => t.name === 'search_catalog'));
  assert.ok(!toolDefinitions(tenant).some((t) => t.name === 'search_catalog'));
  assert.equal(searchCatalog(big, 'subwoofer 18')[0].name, 'Subwoofer 18in');
});

// ---- conversation handling ----
test('first contact with a name: welcome note, reply sent, marked as replied', async () => {
  const d = setup({ script: [say('Hi po Ana! Welcome to Demo Sounds 😊')] });
  const r = await handleEvent(msg('Hello'), tenant, d);
  assert.equal(r.action, 'replied');
  assert.match(systemNote(d.llm.calls[0]), /FIRST reply/);
  assert.match(systemNote(d.llm.calls[0]), /first name.*Ana/);
  assert.equal(d.messenger.sent[0].text, 'Hi po Ana! Welcome to Demo Sounds 😊');
  assert.equal((await d.store.getConversation('P1', 'U1')).bot_replied, 1);

  await handleEvent(msg('magkano po speaker?'), tenant, d);
  assert.match(systemNote(d.llm.calls[1]), /do NOT greet again/);
  const last = d.llm.calls[1].messages.at(-1);
  assert.equal(last.role, 'user');
  assert.match(JSON.stringify(last), /magkano po speaker/);
});

test('first contact with no name available: tells the model not to guess one', async () => {
  const d = setup({ firstName: null });
  await handleEvent(msg('hm po'), tenant, d);
  assert.match(systemNote(d.llm.calls[0]), /first name: unknown, do not use or guess/);
});

test('system prompt is cached and the per-chat note is not', async () => {
  const d = setup();
  await handleEvent(msg('hi'), tenant, d);
  const [fixed, note] = d.llm.calls[0].system;
  assert.deepEqual(fixed.cache_control, { type: 'ephemeral' });
  assert.equal(note.cache_control, undefined);
});

test('Meta webhook retries (same message id) are answered once', async () => {
  const d = setup();
  const m = msg('hello');
  await handleEvent(m, tenant, d);
  const r = await handleEvent(m, tenant, d);
  assert.equal(r.action, 'duplicate');
  assert.equal(d.messenger.sent.length, 1);
});

test('rapid-fire messages: only the newest one triggers a reply', async () => {
  const d = setup({ debounceMs: 10 });
  const a = msg('hello po');
  const b = msg('magkano po yung 12 inch');
  let release;
  const gate = new Promise((r) => (release = r));
  d.sleep = async () => gate;
  const pa = handleEvent(a, tenant, d);
  await new Promise((r) => setTimeout(r, 5));
  const pb = handleEvent(b, tenant, d);
  await new Promise((r) => setTimeout(r, 5));
  release();
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.action, 'superseded');
  assert.equal(rb.action, 'replied');
  assert.equal(d.messenger.sent.length, 1);
  assert.match(JSON.stringify(d.llm.calls[0].messages), /hello po.*magkano po yung 12 inch/);
});

test('staff typing in the inbox pauses the bot for that chat; #bot on resumes it', async () => {
  const d = setup();
  await handleEvent(msg('hi'), tenant, d);
  const echo = await handleEvent({ kind: 'echo', pageId: 'P1', psid: 'U1', mid: 'e1', text: 'Hello po, si Lita ito', images: [], fromBot: false }, tenant, d);
  assert.equal(echo.action, 'staff-replied-bot-paused');
  assert.equal((await handleEvent(msg('ok po'), tenant, d)).action, 'paused');
  assert.equal(d.messenger.sent.length, 1);

  assert.equal((await handleEvent({ kind: 'echo', pageId: 'P1', psid: 'U1', mid: 'e2', text: '#bot on', images: [], fromBot: false }, tenant, d)).action, 'bot-resumed');
  assert.equal((await handleEvent(msg('salamat'), tenant, d)).action, 'replied');
  // the bot's own echoes are ignored
  assert.equal((await handleEvent({ kind: 'echo', pageId: 'P1', psid: 'U1', mid: 'e3', text: 'x', images: [], fromBot: true }, tenant, d)).action, 'ignored-own-echo');
});

test('closing a sale: record_order stores it, alerts the owner, and the reply carries the ref', async () => {
  const order = {
    kind: 'order', items: [{ name: 'Speaker 12in 300W', qty: 2, unit_price: 3500 }],
    customer_name: 'Ana Cruz', mobile: '09171234567', fulfillment: 'delivery', address: 'Cainta, Rizal near SM', payment_method: 'GCash',
  };
  const d = setup({
    script: [
      useTool('record_order', order),
      (req) => {
        const result = JSON.parse(req.messages.at(-1).content[0].content);
        return say(`Recorded na po! Ref: ${result.ref}. Total ₱${result.total}. Pa-send na lang po ng GCash screenshot dito.`);
      },
    ],
  });
  const r = await handleEvent(msg('yes po confirm'), tenant, d);
  const orders = await d.store.listOrders('P1');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].total, 7000);
  assert.equal(orders[0].status, 'for_confirmation');
  assert.match(orders[0].ref, /^ORD-[A-Z2-9]{4}$/);
  assert.match(d.notifier.sent[0], /New order ORD-.*2 x Speaker 12in 300W.*₱7000/s);
  assert.match(r.text, new RegExp(orders[0].ref));
});

test('unpriced items record with total to be confirmed', async () => {
  const d = setup({
    script: [useTool('record_order', { kind: 'order', items: [{ name: 'Wireless mic set', qty: 1, unit_price: null }], customer_name: 'B', mobile: '0917', fulfillment: 'pickup', payment_method: 'Cash' }), say('Noted po!')],
  });
  await handleEvent(msg('kukunin ko po'), tenant, d);
  assert.equal((await d.store.listOrders('P1'))[0].total, null);
  assert.match(d.notifier.sent[0], /price TBC.*to be confirmed/s);
});

test('payment screenshot marks the latest order, never confirms payment itself', async () => {
  const d = setup({ script: [useTool('record_order', { kind: 'order', items: [{ name: 'Speaker 12in 300W', qty: 1, unit_price: 3500 }], customer_name: 'A', mobile: '1', fulfillment: 'pickup', payment_method: 'GCash' }), say('ok po')] });
  await handleEvent(msg('confirm po'), tenant, d);
  d.llm = fakeLLM([useTool('mark_payment_proof', { note: 'GCash ₱3,500' }), say('Salamat po! Ive-verify po ni Ma\'am Lita.')]);
  await handleEvent(msg('', { images: ['https://cdn/receipt.jpg'] }), tenant, d);
  const o = (await d.store.listOrders('P1'))[0];
  assert.equal(o.status, 'payment_proof_sent');
  assert.match(d.notifier.sent.at(-1), /Payment proof sent/);
  assert.equal(d.llm.calls[0].messages.at(-1).content[0].type, 'image');
});

test('handoff pauses the bot and alerts the owner', async () => {
  const d = setup({ script: [useTool('handoff_to_human', { reason: 'angry: defective amp', urgent: true }), say('Pasensya na po talaga. Si Ma\'am Lita na po ang sasagot dito.')] });
  await handleEvent(msg('SIRA YUNG AMP NA BINILI KO!!'), tenant, d);
  assert.ok((await d.store.getConversation('P1', 'U1')).paused_until > Date.now());
  assert.match(d.notifier.sent[0], /🚨.*defective amp/);
  assert.equal((await handleEvent(msg('hello??'), tenant, d)).action, 'paused');
});

test('photo the API cannot fetch: retries once without images', async () => {
  const bad = Object.assign(new Error('Claude API 400: Unable to download the file at url'), { status: 400 });
  const d = setup({ script: [bad, say('Nakita ko po yung photo na sinend nyo.')] });
  const r = await handleEvent(msg('ito po ba meron kayo', { images: ['https://expired.jpg'] }), tenant, d);
  assert.equal(r.action, 'replied');
  assert.equal(JSON.stringify(d.llm.calls[1].messages).includes('"image"'), false);
});

test('API outage: customer gets a polite fallback and the owner is alerted', async () => {
  const d = setup({ script: [Object.assign(new Error('Claude API 529: overloaded'), { status: 529 })] });
  const r = await handleEvent(msg('hello'), tenant, d);
  assert.equal(r.action, 'error');
  assert.match(d.messenger.sent[0].text, /Pasensya na po/);
  assert.match(d.notifier.sent[0], /Bot error/);
});

test('GCash order: the QR image is sent right after the reply; other payments do not get it', async () => {
  const t = { ...tenant, paymentQrUrl: 'https://shop/qr.png' };
  const base = { kind: 'order', items: [{ name: 'Speaker 12in 300W', qty: 1, unit_price: 3500 }], customer_name: 'A', mobile: '1', fulfillment: 'pickup' };
  const d = setup({ script: [useTool('record_order', { ...base, payment_method: 'GCash' }), say('Recorded na po!')] });
  await handleEvent(msg('confirm'), t, d);
  assert.deepEqual(d.messenger.sent.map((m) => m.image || m.text), ['Recorded na po!', 'https://shop/qr.png']);

  const d2 = setup({ script: [useTool('record_order', { ...base, payment_method: 'Cash on pickup' }), say('Noted po!')] });
  await handleEvent(msg('confirm', { psid: 'U9' }), t, d2);
  assert.equal(d2.messenger.sent.some((m) => m.image), false);
});

test('demo tenant: loads, every product has a name, and the prompt stays a sane size', async () => {
  const { tenants, findTenant } = await import('../tenants/index.js');
  const m = findTenant('000000000000000');
  assert.ok(m && tenants.includes(m));
  assert.ok(m.catalog.every((c) => c.name && (c.price === null || c.price > 0)));
  const p = buildSystemPrompt(m);
  assert.match(p, /Party Speaker 12in 300W \[Speakers\]: ₱3,500 \/ pc/);
  assert.ok(p.length < 60000, `prompt is ${p.length} chars`);
});
