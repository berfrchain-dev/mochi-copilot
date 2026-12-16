-- Accounts, their keys and what they used. A key is stored only as its SHA-256: a leaked
-- database gives no working key.
CREATE TABLE IF NOT EXISTS users (
  id          BIGSERIAL PRIMARY KEY,
  label       TEXT NOT NULL,
  wallet      TEXT,
  plan        TEXT NOT NULL DEFAULT 'beta',
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash          TEXT NOT NULL UNIQUE,
  prefix        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS api_keys_user ON api_keys(user_id);

-- Absolute daily totals copied from Redis: the flush is an idempotent upsert, so two instances
-- flushing the same day never double count.
CREATE TABLE IF NOT EXISTS usage_daily (
  user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day             DATE NOT NULL,
  rpc_requests    BIGINT NOT NULL DEFAULT 0,
  rpc_cache_hits  BIGINT NOT NULL DEFAULT 0,
  ai_requests     BIGINT NOT NULL DEFAULT 0,
  ai_micro_usd    BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
