-- Conversation state: one row per customer per Page.
CREATE TABLE IF NOT EXISTS conversations (
  page_id      TEXT NOT NULL,
  psid         TEXT NOT NULL,
  first_name   TEXT,
  bot_replied  INTEGER NOT NULL DEFAULT 0,   -- 1 once the bot has ever replied (welcome only fires before this)
  paused_until INTEGER NOT NULL DEFAULT 0,   -- epoch ms; bot stays silent while a human handles the chat
  last_msg_at  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, psid)
);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id    TEXT NOT NULL,
  psid       TEXT NOT NULL,
  role       TEXT NOT NULL,          -- 'user' | 'assistant' | 'staff'
  content    TEXT NOT NULL,          -- JSON: {text, images:[url]}
  mid        TEXT,                   -- Messenger message id, for de-duplicating retries
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (page_id, psid, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_mid ON messages (mid) WHERE mid IS NOT NULL;

CREATE TABLE IF NOT EXISTS orders (
  ref        TEXT PRIMARY KEY,       -- short code shown to the customer, e.g. ORD-7K2Q
  page_id    TEXT NOT NULL,
  psid       TEXT NOT NULL,
  kind       TEXT NOT NULL,          -- 'order' | 'booking'
  status     TEXT NOT NULL,          -- 'awaiting_payment' | 'payment_proof_sent' | 'for_confirmation' | 'confirmed' | 'cancelled'
  details    TEXT NOT NULL,          -- JSON from the record_order tool
  total      REAL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_page ON orders (page_id, created_at);
