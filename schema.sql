-- Inkasaurus database for Cloudflare D1.
-- Run once: Cloudflare dashboard > Storage & databases > D1 > your database > Console,
-- paste everything below and run it. Safe to run again; it skips what already exists.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  signup_kind   TEXT NOT NULL DEFAULT 'print_shop',
  signup_plan   TEXT NOT NULL DEFAULT 'starter',
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS shops (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  slug          TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL DEFAULT 'print_shop' CHECK (kind IN ('print_shop', 'brand')),
  look          TEXT NOT NULL DEFAULT 'clean' CHECK (look IN ('clean', 'bold', 'team')),
  brand_color   TEXT NOT NULL DEFAULT '#e0216f',
  sections      TEXT NOT NULL DEFAULT '["hero","shop","designer","bulk"]',
  blanks        TEXT NOT NULL DEFAULT '["#ffffff","#1a1a1a","#2f55c9"]',
  plan          TEXT NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter', 'growth', 'pro')),
  status        TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  trial_ends_at INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS attempts (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- ---------- Products, orders and customers (added December 2026) ----------

CREATE TABLE IF NOT EXISTS files (
  id         TEXT PRIMARY KEY,
  shop_id    TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  mime       TEXT NOT NULL,
  data       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  blank       TEXT NOT NULL,
  colors      TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 100 AND 100000),
  art_file_id TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS products_shop ON products (shop_id);

CREATE TABLE IF NOT EXISTS customers (
  id         TEXT PRIMARY KEY,
  shop_id    TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  phone      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (shop_id, email)
);

CREATE TABLE IF NOT EXISTS orders (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  number      INTEGER NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers (id),
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'proof_sent', 'approved', 'paid', 'printing', 'shipped', 'canceled')),
  total_cents INTEGER NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (shop_id, number)
);
CREATE INDEX IF NOT EXISTS orders_shop ON orders (shop_id, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id   TEXT,
  product_name TEXT NOT NULL,
  blank        TEXT NOT NULL,
  color        TEXT NOT NULL,
  sizes        TEXT NOT NULL,
  qty          INTEGER NOT NULL,
  unit_cents   INTEGER NOT NULL,
  art_file_id  TEXT
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items (order_id);

-- Store builder (added December 2026)
ALTER TABLE shops ADD COLUMN layout TEXT;
ALTER TABLE shops ADD COLUMN layout_draft TEXT;

-- Newsletter sign-ups from store pages (added December 2026)
CREATE TABLE IF NOT EXISTS subscribers (
  shop_id    TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, email)
);

-- Supplier connections and supplier products (added December 2026)
CREATE TABLE IF NOT EXISTS supplier_accounts (
  shop_id      TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  supplier     TEXT NOT NULL,
  account      TEXT NOT NULL,
  key_enc      TEXT NOT NULL,
  connected_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, supplier)
);
ALTER TABLE products ADD COLUMN supplier TEXT;

-- Card payments through Stripe (added December 2026)
ALTER TABLE shops ADD COLUMN stripe_account TEXT;
ALTER TABLE shops ADD COLUMN payments_on INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN payment TEXT NOT NULL DEFAULT 'invoice';
ALTER TABLE orders ADD COLUMN paid_at INTEGER;
ALTER TABLE orders ADD COLUMN stripe_session TEXT;
ALTER TABLE order_items ADD COLUMN image TEXT;

-- Plan billing: shops pay Inkasaurus (added December 2026)
ALTER TABLE shops ADD COLUMN stripe_customer TEXT;
ALTER TABLE shops ADD COLUMN stripe_sub TEXT;
ALTER TABLE shops ADD COLUMN sub_status TEXT;
ALTER TABLE shops ADD COLUMN billing_interval TEXT;
ALTER TABLE shops ADD COLUMN period_end INTEGER;
ALTER TABLE shops ADD COLUMN cancel_at_end INTEGER NOT NULL DEFAULT 0;

-- Checkout: shipping, tax, coupons and order tracking (added December 2026)
ALTER TABLE shops ADD COLUMN checkout TEXT;
ALTER TABLE orders ADD COLUMN subtotal_cents INTEGER;
ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN shipping_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN tax_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN coupon_code TEXT;
ALTER TABLE orders ADD COLUMN ship_method TEXT;
ALTER TABLE orders ADD COLUMN ship_address TEXT;
ALTER TABLE orders ADD COLUMN track_token TEXT;
ALTER TABLE orders ADD COLUMN tracking_number TEXT;
ALTER TABLE orders ADD COLUMN carrier TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS orders_track ON orders (track_token);
CREATE TABLE IF NOT EXISTS coupons (
  id         TEXT PRIMARY KEY,
  shop_id    TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  code       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('percent', 'amount')),
  value      INTEGER NOT NULL,
  min_cents  INTEGER NOT NULL DEFAULT 0,
  max_uses   INTEGER,
  uses       INTEGER NOT NULL DEFAULT 0,
  ends_at    INTEGER,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (shop_id, code)
);
ALTER TABLE order_items ADD COLUMN design TEXT;
ALTER TABLE order_items ADD COLUMN mockup_file_id TEXT;

-- Online designer and proofs (added December 2026)
ALTER TABLE products ADD COLUMN designer TEXT;
CREATE TABLE IF NOT EXISTS proofs (
  id          TEXT PRIMARY KEY,
  order_id    TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  file_id     TEXT,
  note        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'changes')),
  reply       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  answered_at INTEGER
);
CREATE INDEX IF NOT EXISTS proofs_order ON proofs (order_id);

-- Staff accounts (added December 2026)
CREATE TABLE IF NOT EXISTS shop_members (
  id         TEXT PRIMARY KEY,
  shop_id    TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  user_id    TEXT REFERENCES users (id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  token_hash TEXT,
  invited_at INTEGER NOT NULL,
  joined_at  INTEGER,
  UNIQUE (shop_id, email)
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_members_user ON shop_members (user_id);
CREATE INDEX IF NOT EXISTS shop_members_token ON shop_members (token_hash);

-- Custom domains for shops (added December 2026)
ALTER TABLE shops ADD COLUMN domain TEXT;
ALTER TABLE shops ADD COLUMN domain_id TEXT;
ALTER TABLE shops ADD COLUMN domain_status TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS shops_domain ON shops (domain);

-- Print partner network: brands send orders to print shops (added December 2026)
ALTER TABLE shops ADD COLUMN partner TEXT;
CREATE TABLE IF NOT EXISTS jobs (
  id              TEXT PRIMARY KEY,
  order_id        TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  brand_shop_id   TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  partner_shop_id TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'quoted', 'accepted', 'printing', 'shipped', 'declined', 'canceled')),
  note            TEXT NOT NULL DEFAULT '',
  quote_cents     INTEGER,
  quote_note      TEXT NOT NULL DEFAULT '',
  tracking_number TEXT,
  carrier         TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_partner ON jobs (partner_shop_id, updated_at);
CREATE INDEX IF NOT EXISTS jobs_brand ON jobs (brand_shop_id, updated_at);
CREATE INDEX IF NOT EXISTS jobs_order ON jobs (order_id);

-- How customers reach a shop, and its returns policy
ALTER TABLE shops ADD COLUMN contact_email TEXT;
ALTER TABLE shops ADD COLUMN policy TEXT;

-- Pro: automatic reminders (added December 2026)
ALTER TABLE shops ADD COLUMN reminders TEXT;
ALTER TABLE orders ADD COLUMN reminded_at INTEGER;
ALTER TABLE proofs ADD COLUMN reminded_at INTEGER;

-- Pro: team stores, tasks, commissions, customer texting (added December 2026)
CREATE TABLE IF NOT EXISTS team_stores (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL,
  message     TEXT NOT NULL DEFAULT '',
  products    TEXT NOT NULL DEFAULT '[]',
  closes_at   INTEGER,
  code        TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (shop_id, slug)
);
CREATE TABLE IF NOT EXISTS tasks (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  due_at      INTEGER,
  assignee    TEXT,
  order_id    TEXT,
  done_at     INTEGER,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_shop ON tasks (shop_id, done_at, due_at);
CREATE TABLE IF NOT EXISTS commission_rates (
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  rate        REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (shop_id, user_id)
);
CREATE TABLE IF NOT EXISTS texts (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  order_id    TEXT,
  phone       TEXT NOT NULL,
  direction   TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  body        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'sent',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS texts_order ON texts (order_id, created_at);
CREATE INDEX IF NOT EXISTS texts_phone ON texts (phone, created_at);
ALTER TABLE orders ADD COLUMN team_store_id TEXT;
ALTER TABLE orders ADD COLUMN sales_rep TEXT;
ALTER TABLE orders ADD COLUMN sms_to TEXT;
ALTER TABLE shops ADD COLUMN texting INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shops ADD COLUMN sms_month TEXT;
ALTER TABLE shops ADD COLUMN sms_count INTEGER NOT NULL DEFAULT 0;

-- Pro: fundraiser team stores, quotes, production calendar, abandoned carts (added December 2026)
ALTER TABLE team_stores ADD COLUMN fund_mode TEXT;
ALTER TABLE team_stores ADD COLUMN fund_value REAL;
ALTER TABLE team_stores ADD COLUMN fund_goal INTEGER;
CREATE TABLE IF NOT EXISTS quotes (
  id            TEXT PRIMARY KEY,
  shop_id       TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  number        INTEGER NOT NULL,
  token         TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('requested', 'draft', 'sent', 'changes', 'approved', 'declined')),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT NOT NULL DEFAULT '',
  request       TEXT NOT NULL DEFAULT '',
  pieces        INTEGER,
  needed_by     INTEGER,
  art_file_id   TEXT,
  items         TEXT NOT NULL DEFAULT '[]',
  discount_cents INTEGER NOT NULL DEFAULT 0,
  shipping_cents INTEGER NOT NULL DEFAULT 0,
  tax_rate      REAL NOT NULL DEFAULT 0,
  note          TEXT NOT NULL DEFAULT '',
  reply         TEXT NOT NULL DEFAULT '',
  expires_at    INTEGER,
  order_id      TEXT,
  sent_at       INTEGER,
  answered_at   INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (shop_id, number)
);
CREATE INDEX IF NOT EXISTS quotes_shop ON quotes (shop_id, updated_at);
ALTER TABLE orders ADD COLUMN print_date TEXT;
ALTER TABLE orders ADD COLUMN due_date TEXT;
ALTER TABLE shops ADD COLUMN day_capacity INTEGER;
CREATE INDEX IF NOT EXISTS orders_print ON orders (shop_id, print_date);
CREATE TABLE IF NOT EXISTS carts (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  items       TEXT NOT NULL,
  team        TEXT,
  token       TEXT NOT NULL UNIQUE,
  emailed_at  INTEGER,
  recovered   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS carts_due ON carts (emailed_at, recovered, updated_at);
CREATE INDEX IF NOT EXISTS carts_shop ON carts (shop_id, email);
CREATE TABLE IF NOT EXISTS mail_optout (
  shop_id     TEXT NOT NULL,
  email       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (shop_id, email)
);

-- Ink-color pricing, deposits, profit, automations, batches, affiliates (added December 2026)
ALTER TABLE products ADD COLUMN ink TEXT;
ALTER TABLE products ADD COLUMN cost_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN inks INTEGER;
ALTER TABLE order_items ADD COLUMN cost_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN paid_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN deposit_cents INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS payments (
  session_id  TEXT PRIMARY KEY,
  order_id    TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_order ON payments (order_id);
CREATE TABLE IF NOT EXISTS order_expenses (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  order_id    TEXT NOT NULL,
  label       TEXT NOT NULL,
  cents       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS expenses_order ON order_expenses (order_id);
CREATE TABLE IF NOT EXISTS automations (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  trigger     TEXT NOT NULL,
  actions     TEXT NOT NULL DEFAULT '[]',
  active      INTEGER NOT NULL DEFAULT 1,
  runs        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automations_shop ON automations (shop_id, trigger);
CREATE TABLE IF NOT EXISTS batches (
  id          TEXT PRIMARY KEY,
  shop_id     TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  orders      TEXT NOT NULL DEFAULT '[]',
  done        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
ALTER TABLE team_stores ADD COLUMN aff_name TEXT;
ALTER TABLE team_stores ADD COLUMN aff_email TEXT;
ALTER TABLE team_stores ADD COLUMN aff_rate REAL;
ALTER TABLE team_stores ADD COLUMN aff_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS team_aff ON team_stores (aff_token);
UPDATE orders SET paid_cents = total_cents WHERE payment = 'paid' AND paid_cents = 0;

-- Connections: Shopify, Etsy and QuickBooks (added December 2026)
CREATE TABLE IF NOT EXISTS connections (
  id           TEXT PRIMARY KEY,
  shop_id      TEXT NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,
  account      TEXT NOT NULL,
  label        TEXT NOT NULL DEFAULT '',
  tokens       TEXT NOT NULL,
  settings     TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'ok',
  last_error   TEXT,
  last_sync_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (shop_id, provider)
);
CREATE INDEX IF NOT EXISTS connections_account ON connections (provider, account);
CREATE TABLE IF NOT EXISTS conn_states (
  state      TEXT PRIMARY KEY,
  shop_id    TEXT NOT NULL,
  provider   TEXT NOT NULL,
  verifier   TEXT,
  extra      TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS listings (
  product_id  TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  shop_id     TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url         TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (product_id, provider)
);
CREATE INDEX IF NOT EXISTS listings_shop ON listings (shop_id, provider);
ALTER TABLE orders ADD COLUMN source TEXT;
ALTER TABLE orders ADD COLUMN source_id TEXT;
ALTER TABLE orders ADD COLUMN source_ref TEXT;
ALTER TABLE orders ADD COLUMN ext_fulfilled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN ext_error TEXT;
ALTER TABLE orders ADD COLUMN qbo_id TEXT;
ALTER TABLE orders ADD COLUMN qbo_at INTEGER;
ALTER TABLE orders ADD COLUMN qbo_error TEXT;
ALTER TABLE customers ADD COLUMN qbo_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS orders_source ON orders (shop_id, source, source_id);
