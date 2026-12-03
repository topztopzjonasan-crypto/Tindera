// SPDX-License-Identifier: AGPL-3.0-only
// DEMO SHOP (fictional). Copy tenants/_template.js for a real shop, or edit this one.
// Everything the bot may say about the business comes from this file.
export default {
  slug: 'demo',
  pageId: '000000000000000',          // replace with your Facebook Page ID
  businessName: 'Tunog Demo Shop',
  assistantName: null,
  ownerName: "Ma'am Lorna",
  humanPauseHours: 12,
  telegramChatId: null,

  about: `Tunog Demo Shop is a small sound-system and lights store in Quezon City selling speakers, amplifiers, microphones and party lights for homes, churches and small events. Walk-ins and Messenger orders welcome.`,

  hours: 'Mon-Sat 9:00 AM - 6:00 PM, closed Sundays and holidays',
  location: {
    address: '123 Sample St., Brgy. Example, Quezon City',
    landmark: 'Beside the 7-Eleven, across the barangay hall',
    mapsLink: null,
  },

  catalog: [
    { name: 'Portable Bluetooth Speaker 8in', category: 'Speakers', price: 1850, unit: 'pc', notes: 'rechargeable, with 1 wired mic, USB/TF/FM' },
    { name: 'Party Speaker 12in 300W', category: 'Speakers', price: 3500, unit: 'pc', notes: '8 ohms, passive, needs an amplifier' },
    { name: 'Party Speaker 15in 500W', category: 'Speakers', price: 5200, unit: 'pc', notes: '8 ohms, passive' },
    { name: 'Karaoke Amplifier 2x150W', category: 'Amplifiers', price: 4300, unit: 'pc', notes: 'Bluetooth, USB, 2 mic inputs with echo' },
    { name: 'Wireless Mic Set (2 handheld)', category: 'Microphones', price: 2400, unit: 'set', notes: 'UHF, up to 50 m range' },
    { name: 'Wired Dynamic Mic', category: 'Microphones', price: 450, unit: 'pc', notes: 'with 5 m cable' },
    { name: 'LED Par Light 54x3W', category: 'Lights', price: 1600, unit: 'pc', notes: 'RGB, sound-activated, DMX' },
    { name: 'Speaker Wire 14AWG', category: 'Accessories', price: 35, unit: 'meter', notes: null },
    { name: 'Line Array Set (rental)', category: 'Rental', price: null, unit: 'day', notes: 'for events; owner quotes per event' },
  ],

  ordering: {
    kinds: ['order'],
    delivery: 'Store pickup, or delivery via Lalamove (Metro Manila, same day if ordered before 2 PM) or J&T (provinces, 3-7 days). Delivery fee is paid by the customer and quoted by staff after the order.',
    payment: 'GCash to 0917 000 0000 (account name L. Demo), bank transfer, or cash on pickup. No COD for provincial orders.',
    afterOrder: 'Staff confirm stock and delivery fee by Messenger within business hours, then the order is prepared.',
  },

  faqs: [
    { q: 'May warranty po ba?', a: '7 days replacement for factory defects, with receipt. Not covered: physical damage, water damage, wrong wiring.' },
    { q: 'Pwede po ba tawad?', a: 'Prices are fixed, but bundles (speaker + amp + mic) get free speaker wire. Bulk orders: the owner gives a quote.' },
    { q: 'Original po ba?', a: 'Yes, all items are brand new and sealed.' },
  ],

  extraRules: ['Do not promise same-day delivery after 2 PM.'],
};
