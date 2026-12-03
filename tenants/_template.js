// SPDX-License-Identifier: AGPL-3.0-only
// Copy this file to tenants/<client-slug>.js for each new client, fill it in,
// then register it in tenants/index.js. Everything the bot may say about the
// business comes from here. If it is not in this file, the bot will NOT state it;
// it will say the team will confirm instead.
export default {
  slug: 'client-slug',
  pageId: '000000000000000',          // Facebook Page ID (Page > About > Page transparency, or Meta Business Suite)
  businessName: 'Business Name',
  assistantName: null,                // e.g. 'Ate Joy'. null = "virtual assistant ng <Business>"
  ownerName: 'the owner',             // who takes over when the bot hands off
  humanPauseHours: 12,                // bot stays quiet this long after staff reply manually or a handoff
  telegramChatId: null,               // optional owner alerts; see SETUP.md

  about: `What the business sells and who it serves, in 2-4 sentences.`,

  hours: 'Mon-Sat 8:00 AM - 6:00 PM',
  location: {
    address: 'Street, Barangay, City, Province',
    landmark: 'Beside / across ...',
    mapsLink: null,
  },

  // Products or services the bot may quote. Leave price null if it must not be quoted in chat.
  catalog: [
    // { name: 'Product name', price: 0, unit: 'pc', notes: 'specs, variants, stock notes' },
  ],

  ordering: {
    kinds: ['order'],                 // 'order' and/or 'booking'
    delivery: 'How delivery / pickup works, fees, areas, lead times.',
    payment: 'Accepted payment methods and exact instructions (e.g. GCash number + account name).',
    afterOrder: 'What happens after an order is recorded (who confirms, how long).',
  },

  // Real questions customers already ask, with the owner's real answers.
  faqs: [
    // { q: 'May warranty po ba?', a: '...' },
  ],

  // Hard rules specific to this business, e.g. 'Do not promise same-day delivery.'
  extraRules: [],
};
