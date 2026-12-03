// SPDX-License-Identifier: AGPL-3.0-only
// Orchestrates one Messenger event: store it, decide whether the bot should answer,
// generate the reply, run order/handoff actions, send. All I/O is injected so tests run offline.
import { generateReply } from './bot.js';

const FALLBACK =
  'Pasensya na po, nagka-problema saglit ang system namin. Babalikan po kayo ng team dito sa lalong madaling panahon. Salamat po sa pasensya! 🙏';

export function makeRef(kind) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return (kind === 'booking' ? 'BKG-' : 'ORD-') + [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

/**
 * deps: { store, llm, messenger, notifier, now(), sleep(ms), debounceMs }
 */
export async function handleEvent(ev, tenant, deps) {
  const { store, messenger, notifier } = deps;
  const now = deps.now ? deps.now() : Date.now();

  // A message the Page sent. Ours (tagged) are already stored; anything else was typed by staff.
  if (ev.kind === 'echo') {
    if (ev.fromBot) return { action: 'ignored-own-echo' };
    const cmd = ev.text.trim().toLowerCase();
    if (cmd === '#bot on') {
      await store.upsertConversation(tenant.pageId, ev.psid, { paused_until: 0 });
      return { action: 'bot-resumed' };
    }
    if (cmd === '#bot off') {
      await store.upsertConversation(tenant.pageId, ev.psid, { paused_until: now + 30 * 24 * 3600e3 });
      return { action: 'bot-paused-30d' };
    }
    await store.addMessage(tenant.pageId, ev.psid, 'staff', { text: ev.text, images: ev.images }, ev.mid);
    await store.upsertConversation(tenant.pageId, ev.psid, {
      paused_until: now + (tenant.humanPauseHours ?? 12) * 3600e3,
    });
    return { action: 'staff-replied-bot-paused' };
  }

  // A customer message.
  const msgId = await store.addMessage(
    tenant.pageId, ev.psid, 'user',
    { text: ev.text, images: ev.images || [], otherAttachments: ev.otherAttachments || [] },
    ev.mid,
  );
  if (msgId === null) return { action: 'duplicate' };

  let conv = await store.getConversation(tenant.pageId, ev.psid);
  if (!conv) {
    const first_name = await messenger.getFirstName(ev.psid);
    conv = await store.upsertConversation(tenant.pageId, ev.psid, { first_name, last_msg_at: now });
  } else {
    conv = await store.upsertConversation(tenant.pageId, ev.psid, { last_msg_at: now });
  }

  if (conv.paused_until > now) return { action: 'paused' };

  await messenger.senderAction(ev.psid, 'mark_seen');
  await messenger.senderAction(ev.psid, 'typing_on');

  // Customers often send several short messages in a row. Wait a moment, and let only
  // the newest message's handler answer them all.
  if (deps.debounceMs) {
    await deps.sleep(deps.debounceMs);
    const latest = await store.latestUserMessageId(tenant.pageId, ev.psid);
    if (latest !== msgId) return { action: 'superseded' };
    conv = await store.getConversation(tenant.pageId, ev.psid);
    if (conv.paused_until > (deps.now ? deps.now() : Date.now())) return { action: 'paused' };
  }

  const history = await store.recentMessages(tenant.pageId, ev.psid, 24);

  let sendQrAfterReply = false;
  const actions = {
    recordOrder: async (input) => {
      const items = input.items || [];
      const allPriced = items.length && items.every((i) => typeof i.unit_price === 'number');
      const total = allPriced ? items.reduce((s, i) => s + i.unit_price * i.qty, 0) : null;
      const ref = makeRef(input.kind);
      await store.createOrder({
        ref, page_id: tenant.pageId, psid: ev.psid, kind: input.kind || 'order',
        status: 'for_confirmation', details: input, total,
      });
      const lines = items.map((i) => `${i.qty} x ${i.name}${typeof i.unit_price === 'number' ? ` @ ₱${i.unit_price}` : ' (price TBC)'}`);
      await notifier.send(tenant,
        `🛒 New ${input.kind || 'order'} ${ref}\n${lines.join('\n')}\nTotal: ${total != null ? '₱' + total : 'to be confirmed'}\n` +
        `${input.customer_name} · ${input.mobile}\n${input.fulfillment}${input.address ? ': ' + input.address : ''}\n` +
        `Pay: ${input.payment_method}${input.schedule ? '\nWhen: ' + input.schedule : ''}${input.notes ? '\nNotes: ' + input.notes : ''}`);
      if (tenant.paymentQrUrl && /gcash|qr/i.test(input.payment_method || '')) sendQrAfterReply = true;
      return {
        ok: true, ref, total, status: 'for_confirmation',
        ...(sendQrAfterReply ? { note: 'The GCash QR image is sent automatically right after your reply. Tell them to scan it.' } : {}),
      };
    },
    markPaymentProof: async (input) => {
      const order = await store.latestOrder(tenant.pageId, ev.psid);
      if (!order) return { ok: false, error: 'no order found for this customer' };
      await store.setOrderStatus(order.ref, 'payment_proof_sent');
      await notifier.send(tenant, `💸 Payment proof sent for ${order.ref} (${input.note || 'photo'}). Please verify in GCash/bank, then reply to the customer.`);
      return { ok: true, ref: order.ref, status: 'payment_proof_sent' };
    },
    handoff: async (input) => {
      await store.upsertConversation(tenant.pageId, ev.psid, {
        paused_until: Date.now() + (tenant.humanPauseHours ?? 12) * 3600e3,
      });
      await notifier.send(tenant,
        `${input.urgent ? '🚨' : '🙋'} Customer ${conv.first_name || ev.psid} needs a person: ${input.reason}. Reply in the Page inbox. The bot is paused for this chat.`);
      return { ok: true, bot_paused: true };
    },
  };

  let reply;
  try {
    reply = await generateReply({ tenant, conv, history, llm: deps.llm, actions });
  } catch (e) {
    console.error('generateReply failed', e);
    await messenger.sendText(ev.psid, FALLBACK);
    await store.addMessage(tenant.pageId, ev.psid, 'assistant', { text: FALLBACK });
    await notifier.send(tenant, `⚠️ Bot error on a chat with ${conv.first_name || ev.psid}; please reply manually. (${String(e.message).slice(0, 120)})`);
    return { action: 'error', error: e };
  }

  if (reply.text) {
    await messenger.sendText(ev.psid, reply.text);
    await store.addMessage(tenant.pageId, ev.psid, 'assistant', { text: reply.text });
    if (!conv.bot_replied) await store.upsertConversation(tenant.pageId, ev.psid, { bot_replied: 1 });
  }
  if (sendQrAfterReply) {
    try {
      await messenger.sendImage(ev.psid, tenant.paymentQrUrl);
      await store.addMessage(tenant.pageId, ev.psid, 'assistant', { text: '[sent the GCash QR image]' });
    } catch (e) {
      console.error('QR send failed', e);
      await notifier.send(tenant, `⚠️ Could not send the GCash QR to ${conv.first_name || ev.psid}; please send it manually.`);
    }
  }
  await messenger.senderAction(ev.psid, 'typing_off');
  return { action: 'replied', text: reply.text, toolCalls: reply.toolCalls };
}
