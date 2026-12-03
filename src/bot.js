// SPDX-License-Identifier: AGPL-3.0-only
// Core conversation logic. Channel-agnostic: it takes a history and returns a reply,
// calling the tools (record_order, mark_payment_proof, handoff_to_human, search_catalog).
import { buildSystemPrompt } from './prompt.js';

export const CATALOG_IN_PROMPT_MAX = 250; // bigger catalogs are searched with a tool instead

export function toolDefinitions(tenant) {
  const kinds = tenant.ordering?.kinds || ['order'];
  const tools = [
    {
      name: 'record_order',
      description:
        'Record a confirmed order or booking AFTER the customer has confirmed the summary. Returns a reference code to give the customer.',
      input_schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: kinds },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Exact catalog name' },
                qty: { type: 'number' },
                unit_price: { type: 'number', description: 'Price from the catalog. Leave out if the catalog has no price for it.' },
              },
              required: ['name', 'qty'],
            },
          },
          customer_name: { type: 'string' },
          mobile: { type: 'string' },
          fulfillment: { type: 'string', enum: ['pickup', 'delivery'] },
          address: { type: 'string', description: 'Full address + landmark, if delivery' },
          payment_method: { type: 'string' },
          schedule: { type: 'string', description: 'Preferred pickup/delivery/booking date and time, if given' },
          notes: { type: 'string' },
        },
        required: ['kind', 'items', 'customer_name', 'mobile', 'fulfillment', 'payment_method'],
      },
    },
    {
      name: 'mark_payment_proof',
      description: 'Call when the customer sends a payment screenshot/receipt for their latest order. Does NOT confirm payment; the owner verifies.',
      input_schema: {
        type: 'object',
        properties: { note: { type: 'string', description: 'e.g. "GCash screenshot, ₱3,500"' } },
        required: [],
      },
    },
    {
      name: 'handoff_to_human',
      description: 'Pause the bot for this customer and alert the owner to reply personally.',
      input_schema: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Short reason, e.g. "angry: item defective", "wants bulk quote"' },
          urgent: { type: 'boolean' },
        },
        required: ['reason'],
      },
    },
  ];
  if ((tenant.catalog?.length || 0) > CATALOG_IN_PROMPT_MAX) {
    tools.push({
      name: 'search_catalog',
      description: 'Search the product catalog by keywords (name, category, size, watts). Always search before quoting a price.',
      input_schema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    });
  }
  return tools;
}

export function searchCatalog(tenant, query, limit = 8) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return (tenant.catalog || [])
    .map((item) => {
      const hay = `${item.name} ${item.category || ''} ${item.notes || ''}`.toLowerCase();
      return { item, score: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}

// Turn stored history into Claude messages: roles must alternate and start with the user.
// Only the newest customer turn carries real images; older photos become a short note.
export function toClaudeMessages(history, { includeImages = true } = {}) {
  const lastUserIdx = history.map((h) => h.role).lastIndexOf('user');
  const msgs = [];
  history.forEach((h, i) => {
    const role = h.role === 'user' ? 'user' : 'assistant';
    const blocks = [];
    if (h.role === 'user' && h.images?.length) {
      if (includeImages && i === lastUserIdx) {
        for (const url of h.images) blocks.push({ type: 'image', source: { type: 'url', url } });
      } else {
        blocks.push({ type: 'text', text: `[customer sent ${h.images.length} photo(s)]` });
      }
    }
    if (h.otherAttachments?.length) blocks.push({ type: 'text', text: `[customer sent: ${h.otherAttachments.join(', ')}]` });
    const text = h.role === 'staff' ? `[reply typed by the shop staff] ${h.text || ''}` : h.text;
    if (text) blocks.push({ type: 'text', text });
    if (!blocks.length) return;
    const prev = msgs[msgs.length - 1];
    if (prev && prev.role === role) prev.content.push(...blocks);
    else msgs.push({ role, content: blocks });
  });
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs;
}

function conversationNote(conv) {
  const parts = [];
  parts.push(conv.bot_replied ? 'The bot has replied in this conversation before: do NOT greet again.' : 'This is the FIRST reply in a new conversation: give the welcome.');
  parts.push(conv.first_name ? `Customer first name (from their profile): ${conv.first_name}` : 'Customer first name: unknown, do not use or guess a name.');
  parts.push(`Current date/time in the Philippines: ${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}`);
  return `# CONVERSATION NOTE\n${parts.join('\n')}`;
}

const textOf = (resp) => resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();

// Strip markdown Messenger can't render.
export function cleanForMessenger(text) {
  return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/gm, '').replace(/^\s*[-*]\s+/gm, '• ').trim();
}

/**
 * @param {object} p
 * @param {object} p.tenant   tenant config
 * @param {object} p.conv     conversation row {first_name, bot_replied}
 * @param {Array}  p.history  [{role:'user'|'assistant'|'staff', text, images}]
 * @param {object} p.llm      {create({system, messages, tools})}
 * @param {object} p.actions  {recordOrder(input), markPaymentProof(input), handoff(input)} -> result object
 * @returns {{text: string, toolCalls: Array}}
 */
export async function generateReply({ tenant, conv, history, llm, actions, maxSteps = 4 }) {
  const system = [
    { type: 'text', text: buildSystemPrompt(tenant), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: conversationNote(conv) },
  ];
  const tools = toolDefinitions(tenant);
  let messages = toClaudeMessages(history);
  const toolCalls = [];
  let lastText = '';

  for (let step = 0; step < maxSteps; step++) {
    let resp;
    try {
      resp = await llm.create({ system, messages, tools });
    } catch (e) {
      // Messenger image URLs sometimes can't be fetched by the API: retry once without images.
      if (e.status === 400 && /image|url/i.test(e.message)) {
        messages = toClaudeMessages(history, { includeImages: false });
        resp = await llm.create({ system, messages, tools });
      } else throw e;
    }
    const t = textOf(resp);
    if (t) lastText = t;
    const uses = resp.content.filter((b) => b.type === 'tool_use');
    if (resp.stop_reason !== 'tool_use' || !uses.length) break;

    const results = [];
    for (const u of uses) {
      let out;
      try {
        if (u.name === 'record_order') out = await actions.recordOrder(u.input);
        else if (u.name === 'mark_payment_proof') out = await actions.markPaymentProof(u.input);
        else if (u.name === 'handoff_to_human') out = await actions.handoff(u.input);
        else if (u.name === 'search_catalog') out = { results: searchCatalog(tenant, u.input.query) };
        else out = { error: 'unknown tool' };
      } catch (e) {
        out = { error: String(e.message || e) };
      }
      toolCalls.push({ name: u.name, input: u.input, output: out });
      results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) });
    }
    messages = [...messages, { role: 'assistant', content: resp.content }, { role: 'user', content: results }];
  }
  return { text: cleanForMessenger(lastText), toolCalls };
}
