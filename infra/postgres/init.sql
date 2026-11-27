CREATE TABLE IF NOT EXISTS payment_attempts (
  id UUID PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  provider_order_id VARCHAR(100) NOT NULL UNIQUE,
  provider_payment_id VARCHAR(100),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  state VARCHAR(32) NOT NULL,
  snapshot JSONB NOT NULL,
  order_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (customer_id, idempotency_key)
);
