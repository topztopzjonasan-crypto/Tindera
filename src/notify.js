// SPDX-License-Identifier: AGPL-3.0-only
// Owner alerts. Telegram is free and works on any phone; if it is not configured,
// alerts only go to the Worker logs and the /admin page.
export class Notifier {
  constructor({ telegramToken, fetchImpl = fetch } = {}) {
    this.telegramToken = telegramToken;
    this.fetch = fetchImpl;
  }

  async send(tenant, text) {
    console.log(`[notify:${tenant.slug}] ${text}`);
    if (!this.telegramToken || !tenant.telegramChatId) return false;
    try {
      const res = await this.fetch(`https://api.telegram.org/bot${this.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: tenant.telegramChatId, text: `[${tenant.businessName}] ${text}` }),
      });
      return res.ok;
    } catch (e) {
      console.error('telegram notify failed', e);
      return false;
    }
  }
}
