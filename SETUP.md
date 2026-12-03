# Setup guide

About 30 to 60 minutes of clicking for the first shop, then about 15 minutes per extra shop. Everything runs on free tiers.

Checked against Meta, Cloudflare and Google docs on 3 Dec 2026. Meta renames menus often; if a label differs, look for the closest match.

---

## 0. What it costs

| Item | Cost |
|---|---|
| Cloudflare Workers + D1 database | Free plan: 100,000 requests/day, 5M rows read and 100k written/day. A busy shop uses well under 1% of this. |
| Meta app, Messenger API, webhooks | Free (replies within 24 hours of the customer's message cost nothing) |
| Gemini API key (default AI) | Free tier with daily request limits; see your limits in Google AI Studio |
| Telegram alerts | Free |
| Domain | Not needed (uses a free `*.workers.dev` address) |

**Free-tier caveats.** When the daily Gemini limit runs out, the bot sends a polite "babalikan po kayo ng team" message and alerts the owner, so no customer is ignored. Google's terms say free-tier content may be used to improve their products. If a shop needs more volume or more privacy, set `LLM_PROVIDER = "claude"` (paid, cents per day for a small shop) or `"openai"` with any OpenAI-compatible provider. See the README.

---

## 1. Write the shop file

```
cp tenants/_template.js tenants/<shop>.js
```

Fill it in and add it to `tenants/index.js` (you can remove `demo`). Get from the shop owner:

- [ ] Products and prices (price `null` = "owner will quote")
- [ ] Store hours, address, landmark
- [ ] Delivery / pickup rules and fees
- [ ] Payment methods with exact details (GCash number + account name)
- [ ] What they want to be called in the chat (`ownerName`)
- [ ] The 5 to 10 questions customers ask most, with the owner's real answers
- [ ] Optional: a public URL of their GCash QR image (`paymentQrUrl`); the bot sends it after GCash orders

The bot will not state anything that is not in this file. Missing info just means it says "i-confirm po ng team".

---

## 1b. Get a free Gemini API key

1. Go to **aistudio.google.com** and sign in with a Google account.
2. Click **Get API key > Create API key**. Copy it (it goes into Cloudflare in step 3, never into the code or a chat).

## 2. Facebook side

You need to be an **admin of the Facebook Page** (Page settings > Page access / "People with Facebook access", with full control).

1. Go to **developers.facebook.com**, log in with your Facebook account, and register as a developer if asked.
2. **My Apps > Create app.** Pick the use case **"Engage with customers on Messenger from Meta"**. Connect it to a Business portfolio (create one for the shop at business.facebook.com if it has none).
3. In the app dashboard: **Use cases > Engage with customers on Messenger > Customize > Messenger API Setup**.
4. **Generate access tokens > Connect**, choose the shop's Page, Continue, Save. Click **Generate** next to the Page to get the **Page access token**. Copy it somewhere safe (it goes into Cloudflare in step 3, never into the code or a chat).
5. **App settings > Basic**: copy the **App secret**. Also set the **Privacy policy URL** to `https://<your-worker>.workers.dev/privacy` (you get this address in step 3).
6. Leave the webhook for now; you need the Worker URL first (step 4).

**Going public (important):** while the app is in Development mode, the bot only answers people who have a role on the app (you, the owner, testers you add under **App roles**). To answer every customer, `pages_messaging` needs **Advanced access**, which per Meta requires **Business Verification** of the business portfolio (DTI/SEC/Mayor's permit documents) and may require **App Review** (a short screen recording of the bot replying, and an explanation of the use case). Start Business Verification early; it can take days to a few weeks.

---

## 3. Cloudflare side (on your laptop)

Needs Node.js 20 or newer.

```bash
cd tindera
npm install
npx wrangler login                     # opens the browser, free Cloudflare account
npx wrangler d1 create tindera         # copy the database_id it prints into wrangler.toml
npm run db:init                        # creates the tables

npx wrangler secret put GEMINI_API_KEY           # from step 1b
npx wrangler secret put META_APP_SECRET          # from step 2.5
npx wrangler secret put META_VERIFY_TOKEN        # invent a random word, e.g. tindera-7f3k2
npx wrangler secret put ADMIN_KEY                # invent a long password for the orders page
npx wrangler secret put PAGE_TOKEN_1234567890    # the Page access token; the number is the Page ID

npm run deploy                         # prints https://tindera.<you>.workers.dev
```

Check the Page ID: the `pageId` in your shop file must equal the Page ID Meta sends. If replies never come, run `npx wrangler tail` and look for `no tenant for page <id>`, then put that id in the shop file and in the secret's name.

---

## 4. Connect the webhook

Back in **Messenger API Setup**:

1. **Configure webhooks**: Callback URL `https://tindera.<you>.workers.dev/webhook`, Verify token = the word you invented. Click **Verify and save**.
2. **Generate access tokens > Add subscriptions** for the Page, tick: **messages, messaging_postbacks, message_echoes**. Confirm.
   (`message_echoes` is what lets the bot notice when the owner replies by hand and go quiet.)
3. In **Meta Business Suite > Inbox > Automations**, turn off "Instant reply" and other automated replies, so they don't clash with the bot.

---

## 5. Test before going live

1. Offline: `npm test` (no internet needed).
2. Live persona check: `GEMINI_API_KEY=... npm run eval` (free). Read the printed chats; they show exactly how the bot talks.
3. Real Messenger: from an account with an app role, message the Page. To see the **welcome greeting**, use an account that has **never** messaged the Page before; your own old chat will not show it again.
4. Try: a price question, "bot ka ba?", a full order, sending a photo as a "receipt", and an angry message. Then check `https://<worker>/admin`.

---

## 6. Optional: order alerts on the owner's phone (Telegram, free)

1. In Telegram, message **@BotFather**, send `/newbot`, follow the steps, copy the token.
2. `npx wrangler secret put TELEGRAM_BOT_TOKEN`
3. The owner opens the new bot in Telegram and presses Start. Get their chat id by opening `https://api.telegram.org/bot<TOKEN>/getUpdates` and copying `"chat":{"id": ...}`.
4. Put that number in `telegramChatId` in the shop file and `npm run deploy`.

---

## 7. Adding another shop

1. `cp tenants/_template.js tenants/<shop>.js`, fill it in, add it to `tenants/index.js`.
2. Connect their Page to the same Meta app (step 2.4), `npx wrangler secret put PAGE_TOKEN_<their page id>`, subscribe the Page's webhook fields (step 4.2).
3. `npm run deploy`.

One Worker, one database, one Meta app serve all shops. The `/admin` page lists every shop's orders. Per-shop admin keys are on the roadmap.

---

## Rules the bot follows (Meta policy, checked 3 Dec 2026)

- It replies within seconds, inside Meta's 24-hour window after the customer's last message. It never messages people first and sends no promotions outside that window.
- It says it is a virtual assistant in the first message and whenever asked. Meta recommends this disclosure.
- Meta's January 2026 ban on general-purpose AI chatbots applies to **WhatsApp**, not Messenger, and a shop's own sales assistant is not "general purpose" anyway.
- When the owner needs more than 24 hours to follow up, the Meta inbox allows a 7-day **Human Agent** reply. Using it from the API needs extra App Review, so this bot does not use it; the owner can reply from the Page inbox as usual.
