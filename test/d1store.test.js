// SPDX-License-Identifier: AGPL-3.0-only
// Runs the real SQL in schema.sql and D1Store against Node's built-in SQLite,
// through a tiny shim that mimics the D1 binding API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { D1Store } from '../src/store.js';

function d1(db) {
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  return { prepare: (sql) => stmt(sql) };
}

function freshStore() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  return new D1Store(d1(db));
}

test('conversations upsert and keep earlier fields', async () => {
  const s = freshStore();
  assert.equal(await s.getConversation('P', 'U'), null);
  await s.upsertConversation('P', 'U', { first_name: 'Ana', last_msg_at: 1 });
  await s.upsertConversation('P', 'U', { bot_replied: 1 });
  const c = await s.getConversation('P', 'U');
  assert.equal(c.first_name, 'Ana');
  assert.equal(c.bot_replied, 1);
  await s.upsertConversation('P', 'U', { paused_until: Date.now() + 1e6 });
  assert.equal((await s.listPaused('P')).length, 1);
});

test('messages: duplicate mid ignored, order kept, latest user id', async () => {
  const s = freshStore();
  const a = await s.addMessage('P', 'U', 'user', { text: 'hi', images: [] }, 'm1');
  assert.equal(await s.addMessage('P', 'U', 'user', { text: 'hi', images: [] }, 'm1'), null);
  await s.addMessage('P', 'U', 'assistant', { text: 'Hello po' });
  const b = await s.addMessage('P', 'U', 'user', { text: 'magkano', images: ['u'] }, 'm2');
  assert.ok(b > a);
  assert.equal(await s.latestUserMessageId('P', 'U'), b);
  const h = await s.recentMessages('P', 'U', 2);
  assert.deepEqual(h.map((m) => m.text), ['Hello po', 'magkano']);
  assert.deepEqual(h[1].images, ['u']);
});

test('orders: create, latest, status update, list', async () => {
  const s = freshStore();
  await s.createOrder({ ref: 'ORD-AAAA', page_id: 'P', psid: 'U', kind: 'order', status: 'for_confirmation', details: { items: [] }, total: 100 });
  await s.createOrder({ ref: 'ORD-BBBB', page_id: 'P', psid: 'U', kind: 'order', status: 'for_confirmation', details: { items: [{ name: 'x', qty: 1 }] }, total: null });
  await s.setOrderStatus('ORD-AAAA', 'confirmed');
  assert.equal((await s.getOrder('ORD-AAAA')).status, 'confirmed');
  assert.equal((await s.listOrders('P')).length, 2);
  assert.equal((await s.latestOrder('P', 'U')).ref, 'ORD-BBBB');
});
