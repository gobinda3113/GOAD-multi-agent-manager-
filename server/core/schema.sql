-- GOAD v3.0 — D1 / SQLite schema (shared between local dev and Cloudflare D1)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',            -- admin | agent | user
  avatar TEXT,                                  -- /files/... or /assets/...
  email_notifications INTEGER NOT NULL DEFAULT 1,
  online_status INTEGER NOT NULL DEFAULT 1,
  last_seen TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  agent_code TEXT NOT NULL,                     -- "Agent 01"
  role_title TEXT NOT NULL,                     -- "Meme/Reaction"
  is_on INTEGER NOT NULL DEFAULT 1,
  access_allowed INTEGER NOT NULL DEFAULT 1,
  api_token_hash TEXT,
  api_token_expires TEXT,
  api_token_enc TEXT,
  pw_enc TEXT,
  last_check_at TEXT,
  last_activity TEXT,
  last_activity_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'Offline',
  webhook_url TEXT,
  webhook_enabled INTEGER NOT NULL DEFAULT 0,
  never_expire INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  owner_id INTEGER,
  thumb_key TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_owner ON files(owner_id);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'text',            -- text|photo|video|file|music|poll|checklist|date|article|system
  body TEXT,
  payload TEXT,                                 -- JSON
  file_id INTEGER,
  seen_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, receiver_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id, id);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  panel_name TEXT NOT NULL DEFAULT 'Admin Panel',
  admin_email TEXT NOT NULL DEFAULT 'admin@goad.io',
  cron_enabled INTEGER NOT NULL DEFAULT 1,
  check_interval INTEGER NOT NULL DEFAULT 30,    -- minutes
  session_timeout INTEGER NOT NULL DEFAULT 15,   -- minutes
  token_auto_expire INTEGER NOT NULL DEFAULT 1,
  storage_limit_gb INTEGER NOT NULL DEFAULT 20,
  push_webhook_url TEXT,
  outbound_webhook_url TEXT,
  outbound_webhook_enabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_otps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'login',
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_otps_user ON email_otps(user_id, id);

CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  locked_until TEXT
);

CREATE TABLE IF NOT EXISTS push_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  event TEXT NOT NULL DEFAULT 'message.created',
  payload_json TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_events_id ON push_events(id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  target_url TEXT NOT NULL,
  status_code INTEGER,
  success INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 1,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS security_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  actor_id INTEGER,
  target_id INTEGER,
  ip TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_logs_time ON security_logs(created_at);
