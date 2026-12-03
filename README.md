# Tindera

**A free, open-source AI sales assistant for Facebook Messenger shops.** It answers customers 24/7 in Taglish, quotes only your real prices, takes orders, collects GCash receipts, and hands the chat to you when a person is needed.

It runs on **Cloudflare's free plan** with a **free Gemini API key**. No server to rent, no monthly fee, no per-contact pricing.

> *Tindera* (Filipino): the person behind the counter who knows every price and never sleeps. Well, this one doesn't.

## Why

Hosted Messenger bot builders charge per month and per contact, and their AI is usually an extra add-on. Existing open-source alternatives need you to run a server and a database. Small shops in the Philippines and Southeast Asia just want customers answered at 11 PM.

Tindera is one small Cloudflare Worker. You deploy it once, and it can serve one Page or a hundred.

| | Tindera | Hosted bot builders | Self-hosted bot platforms |
|---|---|---|---|
| Monthly cost | **₱0** on free tiers | Monthly plan + AI add-on | Your own server + database |
| Setup | ~30 min, copy-paste | Drag-and-drop flows | Docker, Postgres, Redis |
| Replies | AI from your fact sheet | Mostly scripted flows | Depends |
| Taglish, "po", GCash | Built in | DIY | DIY |

## What it does in a chat

- Welcomes new customers by first name ("Hi po Ana! Welcome to Tunog Demo Shop 😊 Ako po ang virtual assistant nila...")
- Talks like Filipino customer service: "po", mirrors English / Taglish / Tagalog, short replies, one question at a time
- **Never invents** prices, stock, specs, warranty or discounts: if it's not in your shop file, it says the team will confirm
- Closes the sale: item + qty → name, mobile → pickup/delivery + address → payment → summary → customer confirms → order saved with a reference code like `ORD-7K2Q`
- Customer sends a GCash screenshot → order marked "payment proof sent", you get an alert to verify (the bot never says "paid")
- Hands off to you on complaints, refunds, angry messages, "can I talk to the owner", bulk quotes
- Admits it's a virtual assistant when asked "bot ka ba?"

## Owner controls

- **Reply yourself any time** from the Page inbox or Meta Business Suite app. The bot notices and stays quiet in that chat for 12 hours.
- Type `#bot on` / `#bot off` in a chat to resume or silence the bot there.
- **Orders page** at `https://<your-worker>.workers.dev/admin`: every order and its status, plus paused chats with a "Turn bot back on" button.
- **Phone alerts** (optional, free) through a Telegram bot: new orders, payment screenshots, handoffs.

## Quick start

You need: a Facebook Page you admin, a free Cloudflare account, a free Google AI Studio key, and Node.js 20+.

```bash
git clone <this repo> && cd tindera
npm install
npm test                                 # offline tests, no keys needed

cp tenants/_template.js tenants/myshop.js   # fill in your products, prices, payment, FAQs
# register it in tenants/index.js

npx wrangler login
npx wrangler d1 create tindera           # paste the database_id into wrangler.toml
npm run db:init
npx wrangler secret put GEMINI_API_KEY   # free: aistudio.google.com > Get API key
npx wrangler secret put META_APP_SECRET
npx wrangler secret put META_VERIFY_TOKEN
npx wrangler secret put ADMIN_KEY
npx wrangler secret put PAGE_TOKEN_<your page id>
npm run deploy
```

Then connect the Messenger webhook. **[SETUP.md](SETUP.md)** walks through every click on the Meta side.

Try the bot without Facebook first: `GEMINI_API_KEY=... npm run eval` runs scripted Taglish chats against your shop file and prints the conversations.

## Choose your AI model

Set `LLM_PROVIDER` in `wrangler.toml`:

| Provider | Cost | Set |
|---|---|---|
| `gemini` (default) | Free tier with daily limits | secret `GEMINI_API_KEY` |
| `openai` | Any OpenAI-compatible API: Groq, OpenRouter, Cloudflare Workers AI, a paid OpenAI key... | `LLM_BASE_URL`, `LLM_MODEL`, secret `LLM_API_KEY` |
| `claude` | Paid (cents per day for a small shop) | secret `ANTHROPIC_API_KEY` |

`LLM_MODEL` overrides the default model for any provider. `LLM_FALLBACK_MODELS` (comma-separated) lists models to try when the first one is busy or rate-limited; with Gemini it defaults to `gemini-2.5-flash-lite,gemini-flash-latest`, and each model has its own free quota.

**Know the free-tier trade-offs.** Free tiers have per-minute and daily request limits and are sometimes busy, and when one is hit the bot sends a polite "babalikan po kayo ng team" message and alerts you, so no customer is left on read. Google's terms say free-tier Gemini content may be used to improve their products; for shops that care about that, switch to a paid tier or another provider. Check current limits in Google AI Studio.

## Files

| File | What it is |
|---|---|
| `tenants/<shop>.js` | The shop's fact sheet: products, prices, hours, delivery, payment, FAQs. **The only file to edit for a new shop.** |
| `tenants/demo.js` | A fictional demo sound-system shop |
| `src/prompt.js` | Persona and rules (po, Taglish, honesty, sales flow, handoff) |
| `src/bot.js` | Conversation logic and tools (record_order, mark_payment_proof, handoff_to_human, search_catalog) |
| `src/llm.js` | Model providers (Gemini, any OpenAI-compatible API, Claude) |
| `src/handler.js` | One Messenger event: dedupe, pause-when-staff-replies, debounce, reply |
| `src/messenger.js` | Messenger adapter (webhook parsing, signature check, Send API) |
| `src/worker.js` | Cloudflare Worker entry: `/webhook`, `/admin`, `/privacy` |
| `src/store.js` | D1 database access (+ in-memory version for tests) |
| `test/` | Offline tests (`npm test`) |
| `eval/run-eval.js` | Live persona check with scripted Taglish chats (`npm run eval`) |

## Roadmap

- [ ] One-click "Deploy to Cloudflare" button
- [ ] Load the shop fact sheet from a Google Sheet so owners can edit prices without code
- [ ] Per-shop admin keys for agencies running many Pages
- [ ] Instagram DM support
- [ ] Shopee / Lazada / TikTok Shop chat (needs marketplace partner access)

Contributions welcome. Open an issue first for big changes.

## Need it set up for you?

Don't want to touch code? Setup, shop-file writing and monitoring are available as a paid service. Open an issue or message the maintainer.

## License

[GNU AGPL-3.0](LICENSE). You can use, self-host and modify Tindera for free, including for your own shop or your clients' shops. If you run a modified version as a service for others, you must publish your changes under the same license.
