// SPDX-License-Identifier: AGPL-3.0-only
// Cloudflare Worker entry: Meta webhook + a small owner dashboard at /admin.
import { verifySignature, parseWebhook, MessengerClient } from './messenger.js';
import { handleEvent } from './handler.js';
import { makeLLM } from './llm.js';
import { D1Store } from './store.js';
import { Notifier } from './notify.js';
import { tenants, findTenant } from '../tenants/index.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function deps(env, tenant) {
  return {
    store: new D1Store(env.DB),
    llm: makeLLM(env),
    messenger: new MessengerClient({ pageToken: env[`PAGE_TOKEN_${tenant.pageId}`], version: env.GRAPH_API_VERSION }),
    notifier: new Notifier({ telegramToken: env.TELEGRAM_BOT_TOKEN }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    debounceMs: 2500,
  };
}

async function webhook(request, env, ctx) {
  const raw = await request.text();
  if (!(await verifySignature(raw, request.headers.get('x-hub-signature-256'), env.META_APP_SECRET))) {
    return new Response('bad signature', { status: 401 });
  }
  const events = parseWebhook(JSON.parse(raw));
  for (const ev of events) {
    const tenant = findTenant(ev.pageId);
    if (!tenant) { console.warn('no tenant for page', ev.pageId); continue; }
    // Answer Meta right away; do the slow work after (up to 30 s on the free plan).
    ctx.waitUntil(handleEvent(ev, tenant, deps(env, tenant)).catch((e) => console.error('handleEvent', e)));
  }
  return new Response('EVENT_RECEIVED');
}

const page = (body) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orders</title><style>body{font:15px system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;background:#fafafa;color:#222}
.card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:12px;margin:10px 0}.muted{color:#666;font-size:13px}
.st{display:inline-block;padding:2px 8px;border-radius:99px;background:#eef;font-size:12px}button,select,input{font:inherit;padding:6px 10px}
h1{font-size:20px}h2{font-size:16px;margin-top:24px}</style>${body}`, { headers: { 'content-type': 'text/html; charset=utf-8' } });

async function admin(request, env) {
  const url = new URL(request.url);
  const cookie = request.headers.get('cookie') || '';
  const want = env.ADMIN_KEY ? await sha256(env.ADMIN_KEY) : null;
  const authed = want && cookie.includes(`admin=${want}`);

  if (url.pathname === '/admin/login' && request.method === 'POST') {
    const form = await request.formData();
    if (want && (await sha256(String(form.get('key') || ''))) === want) {
      return new Response(null, { status: 303, headers: { location: '/admin', 'set-cookie': `admin=${want}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000` } });
    }
    return page('<p>Wrong key.</p><a href="/admin">Try again</a>');
  }
  if (!authed) {
    return page('<h1>Shop orders</h1><form method="post" action="/admin/login"><input name="key" type="password" placeholder="Admin key" autofocus> <button>Log in</button></form>');
  }

  const store = new D1Store(env.DB);
  if (request.method === 'POST') {
    const form = await request.formData();
    if (url.pathname === '/admin/status') await store.setOrderStatus(String(form.get('ref')), String(form.get('status')));
    if (url.pathname === '/admin/resume') await store.upsertConversation(String(form.get('page')), String(form.get('psid')), { paused_until: 0 });
    return new Response(null, { status: 303, headers: { location: '/admin' } });
  }

  const statuses = ['for_confirmation', 'awaiting_payment', 'payment_proof_sent', 'confirmed', 'completed', 'cancelled'];
  let html = '<h1>Shop orders</h1>';
  for (const t of tenants) {
    const orders = await store.listOrders(t.pageId, 100);
    const paused = await store.listPaused(t.pageId);
    html += `<h2>${esc(t.businessName)}</h2>`;
    if (paused.length) {
      html += '<div class="card"><b>Chats handled by a person (bot paused)</b>';
      for (const c of paused) {
        html += `<form method="post" action="/admin/resume" style="margin:6px 0">${esc(c.first_name || c.psid)} <span class="muted">until ${new Date(c.paused_until).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</span>
<input type="hidden" name="page" value="${esc(t.pageId)}"><input type="hidden" name="psid" value="${esc(c.psid)}"> <button>Turn bot back on</button></form>`;
      }
      html += '</div>';
    }
    if (!orders.length) html += '<p class="muted">No orders yet.</p>';
    for (const o of orders) {
      const d = o.details;
      html += `<div class="card"><b>${esc(o.ref)}</b> <span class="st">${esc(o.status)}</span>
<div class="muted">${new Date(o.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</div>
<div>${(d.items || []).map((i) => `${esc(i.qty)} × ${esc(i.name)}${typeof i.unit_price === 'number' ? ` @ ₱${esc(i.unit_price)}` : ' (price TBC)'}`).join('<br>')}</div>
<div>Total: ${o.total != null ? '₱' + esc(o.total) : 'to be confirmed'}</div>
<div>${esc(d.customer_name)} · ${esc(d.mobile)} · ${esc(d.fulfillment)}${d.address ? ': ' + esc(d.address) : ''}</div>
<div>Pay: ${esc(d.payment_method)}${d.schedule ? ' · When: ' + esc(d.schedule) : ''}${d.notes ? '<br>Notes: ' + esc(d.notes) : ''}</div>
<form method="post" action="/admin/status" style="margin-top:6px"><input type="hidden" name="ref" value="${esc(o.ref)}">
<select name="status">${statuses.map((s) => `<option${s === o.status ? ' selected' : ''}>${s}</option>`).join('')}</select> <button>Update</button></form></div>`;
    }
  }
  return page(html);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/webhook') {
      if (request.method === 'GET') {
        const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === env.META_VERIFY_TOKEN;
        return ok ? new Response(url.searchParams.get('hub.challenge')) : new Response('forbidden', { status: 403 });
      }
      if (request.method === 'POST') return webhook(request, env, ctx);
    }
    if (url.pathname.startsWith('/admin')) return admin(request, env);
    if (url.pathname === '/privacy') {
      return page('<h1>Privacy</h1><p>This Messenger assistant stores the messages you send to the Page and any order details you give (name, mobile number, address) so the shop can process your order. They are processed by the shop&#39;s AI provider to write replies and are not shared with anyone else. To have your data deleted, message the Page and ask.</p>');
    }
    return new Response('ok');
  },
};
