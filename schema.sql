CREATE TABLE IF NOT EXISTS payments (
  order_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  product TEXT NOT NULL,
  stars INTEGER NOT NULL,
  credits INTEGER NOT NULL DEFAULT 0,
  is_vip INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  telegram_charge_id TEXT UNIQUE,
  redeemed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  redeemed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(telegram_id, status);
