// SPDX-License-Identifier: AGPL-3.0-only
// Storage. D1Store runs on Cloudflare; MemoryStore is the same interface for tests and local evals.

const now = () => Date.now();

export class D1Store {
  constructor(db) {
    this.db = db;
  }

  async getConversation(pageId, psid) {
    return this.db.prepare('SELECT * FROM conversations WHERE page_id = ? AND psid = ?').bind(pageId, psid).first();
  }

  async upsertConversation(pageId, psid, f) {
    const cur = (await this.getConversation(pageId, psid)) || {
      first_name: null, bot_replied: 0, paused_until: 0, last_msg_at: 0,
    };
    const row = { ...cur, ...f };
    await this.db.prepare(
      `INSERT INTO conversations (page_id, psid, first_name, bot_replied, paused_until, last_msg_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (page_id, psid) DO UPDATE SET first_name = excluded.first_name,
         bot_replied = excluded.bot_replied, paused_until = excluded.paused_until, last_msg_at = excluded.last_msg_at`,
    ).bind(pageId, psid, row.first_name, row.bot_replied, row.paused_until, row.last_msg_at).run();
    return { page_id: pageId, psid, ...row };
  }

  // Returns the new row id, or null if this Messenger message id was already stored (a webhook retry).
  async addMessage(pageId, psid, role, content, mid = null) {
    try {
      const r = await this.db.prepare(
        'INSERT INTO messages (page_id, psid, role, content, mid, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(pageId, psid, role, JSON.stringify(content), mid, now()).run();
      return r.meta.last_row_id;
    } catch (e) {
      if (String(e).includes('UNIQUE')) return null;
      throw e;
    }
  }

  async recentMessages(pageId, psid, limit = 20) {
    const { results } = await this.db.prepare(
      'SELECT id, role, content, created_at FROM messages WHERE page_id = ? AND psid = ? ORDER BY id DESC LIMIT ?',
    ).bind(pageId, psid, limit).all();
    return results.reverse().map((r) => ({ id: r.id, role: r.role, ...JSON.parse(r.content), at: r.created_at }));
  }

  async latestUserMessageId(pageId, psid) {
    const r = await this.db.prepare(
      "SELECT id FROM messages WHERE page_id = ? AND psid = ? AND role = 'user' ORDER BY id DESC LIMIT 1",
    ).bind(pageId, psid).first();
    return r?.id ?? null;
  }

  async createOrder(o) {
    await this.db.prepare(
      'INSERT INTO orders (ref, page_id, psid, kind, status, details, total, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(o.ref, o.page_id, o.psid, o.kind, o.status, JSON.stringify(o.details), o.total, now(), now()).run();
    return o;
  }

  async latestOrder(pageId, psid) {
    const r = await this.db.prepare(
      'SELECT * FROM orders WHERE page_id = ? AND psid = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).bind(pageId, psid).first();
    return r ? { ...r, details: JSON.parse(r.details) } : null;
  }

  async getOrder(ref) {
    const r = await this.db.prepare('SELECT * FROM orders WHERE ref = ?').bind(ref).first();
    return r ? { ...r, details: JSON.parse(r.details) } : null;
  }

  async setOrderStatus(ref, status) {
    await this.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE ref = ?').bind(status, now(), ref).run();
  }

  async listOrders(pageId, limit = 100) {
    const { results } = await this.db.prepare(
      'SELECT * FROM orders WHERE page_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ).bind(pageId, limit).all();
    return results.map((r) => ({ ...r, details: JSON.parse(r.details) }));
  }

  async listPaused(pageId) {
    const { results } = await this.db.prepare(
      'SELECT * FROM conversations WHERE page_id = ? AND paused_until > ? ORDER BY last_msg_at DESC',
    ).bind(pageId, now()).all();
    return results;
  }
}

export class MemoryStore {
  constructor() {
    this.convs = new Map();
    this.msgs = [];
    this.orders = new Map();
    this.seq = 0;
  }
  #k(p, s) { return `${p}:${s}`; }
  async getConversation(p, s) { return this.convs.get(this.#k(p, s)) || null; }
  async upsertConversation(p, s, f) {
    const cur = this.convs.get(this.#k(p, s)) || { page_id: p, psid: s, first_name: null, bot_replied: 0, paused_until: 0, last_msg_at: 0 };
    const row = { ...cur, ...f };
    this.convs.set(this.#k(p, s), row);
    return row;
  }
  async addMessage(p, s, role, content, mid = null) {
    if (mid && this.msgs.some((m) => m.mid === mid)) return null;
    const id = ++this.seq;
    this.msgs.push({ id, page_id: p, psid: s, role, content: JSON.parse(JSON.stringify(content)), mid, at: now() });
    return id;
  }
  async recentMessages(p, s, limit = 20) {
    return this.msgs.filter((m) => m.page_id === p && m.psid === s).slice(-limit)
      .map((m) => ({ id: m.id, role: m.role, ...m.content, at: m.at }));
  }
  async latestUserMessageId(p, s) {
    const u = this.msgs.filter((m) => m.page_id === p && m.psid === s && m.role === 'user');
    return u.length ? u[u.length - 1].id : null;
  }
  async createOrder(o) { this.orders.set(o.ref, { ...o, created_at: now(), updated_at: now() }); return o; }
  async latestOrder(p, s) {
    const list = [...this.orders.values()].filter((o) => o.page_id === p && o.psid === s);
    return list[list.length - 1] || null;
  }
  async getOrder(ref) { return this.orders.get(ref) || null; }
  async setOrderStatus(ref, status) { const o = this.orders.get(ref); if (o) o.status = status; }
  async listOrders(p) { return [...this.orders.values()].filter((o) => o.page_id === p).reverse(); }
  async listPaused(p) { return [...this.convs.values()].filter((c) => c.page_id === p && c.paused_until > now()); }
}
