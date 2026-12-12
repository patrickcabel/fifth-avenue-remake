const SCHEMA = `
CREATE TABLE IF NOT EXISTS fifth_requests (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  guests INTEGER,
  date TEXT,
  time TEXT,
  table_count INTEGER,
  duration_minutes INTEGER,
  mode TEXT,
  minutes INTEGER,
  address TEXT,
  vapi_call_id TEXT,
  request_key TEXT,
  fingerprint TEXT,
  confirmed_at BIGINT,
  accepted_at BIGINT,
  ready_at BIGINT,
  arrived_at BIGINT,
  no_show_at BIGINT,
  cancelled_at BIGINT,
  cancellation_reason TEXT,
  notified BOOLEAN,
  source TEXT,
  timezone TEXT,
  reason TEXT,
  subtotal INTEGER,
  items JSONB,
  marked_ready_at BIGINT,
  collected_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT,
  revision INTEGER NOT NULL,
  confirmation_number TEXT,
  preparing_at BIGINT,
  seated_at BIGINT,
  completed_at BIGINT,
  table_ids JSONB
);
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS subtotal INTEGER;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS items JSONB;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS marked_ready_at BIGINT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS collected_at BIGINT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS confirmation_number TEXT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS preparing_at BIGINT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS seated_at BIGINT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS completed_at BIGINT;
ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS table_ids JSONB;
CREATE UNIQUE INDEX IF NOT EXISTS fifth_requests_confirmation_number ON fifth_requests (confirmation_number) WHERE confirmation_number IS NOT NULL;
CREATE TABLE IF NOT EXISTS fifth_request_events (
  id BIGSERIAL PRIMARY KEY,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL,
  at BIGINT NOT NULL,
  actor TEXT,
  actor_code TEXT,
  actor_id TEXT,
  reason TEXT,
  minutes INTEGER,
  payload JSONB
);
CREATE INDEX IF NOT EXISTS fifth_request_events_request_id ON fifth_request_events (request_id, at);
CREATE TABLE IF NOT EXISTS fifth_order_items (
  id BIGSERIAL PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES fifth_requests (id) ON DELETE CASCADE,
  menu_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  price INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS fifth_menu_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  available BOOLEAN NOT NULL DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS fifth_outbox (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  kind TEXT NOT NULL,
  channel TEXT NOT NULL,
  recipient JSONB,
  message JSONB,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  created_at BIGINT NOT NULL,
  updated_at BIGINT,
  sent_at BIGINT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS fifth_pickup_settings (
  id BOOLEAN PRIMARY KEY DEFAULT true,
  paused BOOLEAN NOT NULL DEFAULT false,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS fifth_reservation_rules (
  id BOOLEAN PRIMARY KEY DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 0,
  total_tables INTEGER,
  walk_in_tables INTEGER,
  duration_minutes INTEGER NOT NULL DEFAULT 120,
  no_show_minutes INTEGER NOT NULL DEFAULT 15,
  hours JSONB NOT NULL DEFAULT '[]',
  default_hours_applied BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS fifth_host_state (
  id BOOLEAN PRIMARY KEY DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 0,
  state JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS fifth_staff_users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 1,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at BIGINT
);
CREATE TABLE IF NOT EXISTS fifth_staff_account (
  id BOOLEAN PRIMARY KEY DEFAULT true,
  username TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL
);
`;

let pool = null;
let poolUrl = null;

// Synchronous on purpose: every store needs a ready pool the moment it is built.
// The previous async version handed out a Promise, so every query threw
// "pool.query is not a function" and live requests failed silently.
function createPool(url) {
  if (!url) throw new Error('DATABASE_URL is required to create a database pool.');
  if (pool) return pool;
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: url,
    max: Number(process.env.PG_POOL_MAX) || 5,
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS) || 10000,
    idleTimeoutMillis: 30000,
  });
  poolUrl = url;
  pool.on('error', (error) => console.error('PostgreSQL idle client error: ' + error.message));
  return pool;
}

async function initDatabase(url) {
  const p = createPool(url);
  await p.query(SCHEMA);
  return p;
}

async function closeDatabase() {
  if (!pool) return;
  const current = pool;
  pool = null;
  poolUrl = null;
  await current.end();
}

async function withTransaction(p, work) {
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function isDatabaseConfigured(env) {
  return Boolean((env || process.env).DATABASE_URL);
}

module.exports = {
  createPool,
  initDatabase,
  closeDatabase,
  withTransaction,
  isDatabaseConfigured,
  SCHEMA,
  get poolUrl() { return poolUrl; },
};
