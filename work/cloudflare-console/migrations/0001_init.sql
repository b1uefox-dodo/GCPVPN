-- Multi-user GCP VPN Console initial schema (Cloudflare D1 / SQLite)

-- 1. Nodes registry & cached runtime state (GCP Service Account secrets stay in Workers Secrets)
CREATE TABLE IF NOT EXISTS nodes (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  project            TEXT NOT NULL DEFAULT '',
  zone               TEXT NOT NULL DEFAULT '',
  vm                 TEXT NOT NULL DEFAULT '',
  region             TEXT NOT NULL DEFAULT '',
  tag                TEXT NOT NULL DEFAULT '',
  limit_gib          INTEGER NOT NULL DEFAULT 550,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  enabled            INTEGER NOT NULL DEFAULT 1,
  agent_token_hash   TEXT,
  status             TEXT NOT NULL DEFAULT 'UNKNOWN',
  current_ip         TEXT,
  machine_type       TEXT,
  gcp_instance_id    TEXT,
  gcp_egress_bytes   INTEGER,
  gcp_egress_cycle   TEXT,
  gcp_synced_at      INTEGER,
  local_tx_bytes     INTEGER,
  local_tx_cycle     TEXT,
  agent_last_seen_at INTEGER,
  agent_xray_version TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

-- 2. Users table (immutable id used as Xray email, rotatable UUID & 256-bit sub_token)
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  note       TEXT NOT NULL DEFAULT '',
  uuid       TEXT NOT NULL UNIQUE,
  sub_token  TEXT NOT NULL UNIQUE,
  enabled    INTEGER NOT NULL DEFAULT 1,
  expire_at  INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_enabled ON users(enabled);

-- 3. User x Node monthly quota matrix (persists across billing cycles)
CREATE TABLE IF NOT EXISTS user_node_quotas (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id     TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  enabled     INTEGER NOT NULL DEFAULT 1,
  quota_bytes INTEGER,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_unq_node_enabled ON user_node_quotas(node_id, enabled);

-- 4. Monthly per-user per-node traffic ledger (auto-resets via YYYY-MM cycle_key)
CREATE TABLE IF NOT EXISTS usage_monthly (
  cycle_key      TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  upload_bytes   INTEGER NOT NULL DEFAULT 0,
  download_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (cycle_key, user_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_usage_cycle_node ON usage_monthly(cycle_key, node_id);

-- 5. Idempotency table for node traffic delta batches
CREATE TABLE IF NOT EXISTS sync_batches (
  batch_id    TEXT PRIMARY KEY,
  node_id     TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  cycle_key   TEXT NOT NULL,
  delta_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_batches_created ON sync_batches(created_at);

-- 6. Audit logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  target     TEXT,
  detail     TEXT,
  ip         TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
