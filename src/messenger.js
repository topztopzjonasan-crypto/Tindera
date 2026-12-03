// SPDX-License-Identifier: AGPL-3.0-only
// Thin Messenger adapter: webhook parsing, signature check, Send API.
// A second channel (Instagram, GHL, WhatsApp) would be another adapter like this one.

export const BOT_METADATA = 'sent-by-bot';

export async function verifySignature(rawBody, header, appSecret) {
  if (!header || !header.startsWith('sha256=') || !appSecret) return false;
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const expected = 'sha256=' + hex;
  if (expected.length !== header.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}

// Flatten a webhook payload into simple events.
export function parseWebhook(body) {
  const events = [];
  if (body?.object !== 'page') return events;
  for (const entry of body.entry || []) {
    for (const m of entry.messaging || []) {
      const pageId = String(entry.id);
      if (m.message) {
        const msg = m.message;
        const images = (msg.attachments || [])
          .filter((a) => a.type === 'image' && a.payload?.url)
          .map((a) => a.payload.url);
        const otherAttachments = (msg.attachments || []).filter((a) => a.type !== 'image').map((a) => a.type);
        if (msg.is_echo) {
          events.push({
            kind: 'echo', pageId, psid: String(m.recipient.id), mid: msg.mid,
            text: msg.text || '', images, fromBot: msg.metadata === BOT_METADATA,
          });
        } else {
          events.push({
            kind: 'message', pageId, psid: String(m.sender.id), mid: msg.mid,
            text: msg.text || msg.quick_reply?.payload || '', images, otherAttachments,
          });
        }
      } else if (m.postback) {
        events.push({
          kind: 'message', pageId, psid: String(m.sender.id), mid: null,
          text: m.postback.title || m.postback.payload || 'Get Started', images: [], otherAttachments: [],
        });
      }
    }
  }
  return events;
}

// Messenger caps a text message at 2000 characters.
export function chunkText(text, max = 1900) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export class MessengerClient {
  constructor({ pageToken, version = 'v26.0', fetchImpl = fetch }) {
    this.token = pageToken;
    this.base = `https://graph.facebook.com/${version}`;
    this.fetch = fetchImpl;
  }

  async #post(path, payload) {
    const res = await this.fetch(`${this.base}${path}?access_token=${encodeURIComponent(this.token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`Graph ${path} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  senderAction(psid, action) {
    return this.#post('/me/messages', { recipient: { id: psid }, sender_action: action }).catch(() => null);
  }

  async sendText(psid, text) {
    for (const part of chunkText(text)) {
      await this.#post('/me/messages', {
        recipient: { id: psid },
        messaging_type: 'RESPONSE',
        message: { text: part, metadata: BOT_METADATA },
      });
    }
  }

  async sendImage(psid, url) {
    await this.#post('/me/messages', {
      recipient: { id: psid },
      messaging_type: 'RESPONSE',
      message: { attachment: { type: 'image', payload: { url, is_reusable: true } }, metadata: BOT_METADATA },
    });
  }

  async getFirstName(psid) {
    try {
      const res = await this.fetch(`${this.base}/${psid}?fields=first_name&access_token=${encodeURIComponent(this.token)}`);
      if (!res.ok) return null;
      const data = await res.json();
      return data.first_name || null;
    } catch {
      return null;
    }
  }
}
