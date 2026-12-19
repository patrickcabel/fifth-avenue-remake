#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { exportDatabase, verifySnapshot, restoreDatabase, countRows } = require('../postgres-backup.cjs');

const root = path.join(__dirname, '..');

function usage() {
  console.log('Usage: node work/postgres-backup.cjs export [--out DIR]');
  console.log('       node work/postgres-backup.cjs verify FILE');
  console.log('       node work/postgres-backup.cjs restore FILE --confirm-restore');
}

function databaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) throw Error('DATABASE_URL is required. Use the External Database URL from your database provider.');
  return url;
}

function sslFor(url, env = process.env) {
  let parsed;
  try { parsed = new URL(url); } catch { throw Error('DATABASE_URL is not a valid PostgreSQL URL.'); }
  // Render's external endpoint requires TLS, but a database running beside the
  // app (Docker, a VM) usually has TLS off. `sslmode=disable` in DATABASE_URL or
  // PGSSLMODE=disable keeps those self-hosted restores working.
  const mode = String(parsed.searchParams.get('sslmode') || env.PGSSLMODE || '').toLowerCase();
  if (mode === 'disable') return false;
  if (['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) return false;
  return { rejectUnauthorized: false };
}

function createPool() {
  const { Pool } = require('pg');
  const url = databaseUrl();
  return new Pool({
    connectionString: url,
    max: 2,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 5000,
    ssl: sslFor(url),
  });
}

function backupDir() {
  return path.join(process.env.BACKUP_DIR || path.join(root, 'backups'), 'postgres');
}

function timestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return now.getUTCFullYear() + pad(now.getUTCMonth() + 1) + pad(now.getUTCDate()) + '-' + pad(now.getUTCHours()) + pad(now.getUTCMinutes()) + pad(now.getUTCSeconds());
}

function writeSnapshot(snapshot, dir = backupDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'postgres-' + timestamp() + '-' + crypto.randomBytes(3).toString('hex') + '.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(snapshot), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return file;
}

function readSnapshot(file) {
  const resolved = path.resolve(file);
  const stat = fs.statSync(resolved);
  if (stat.size > 512 * 1024 * 1024) throw Error('Backup file is larger than 512 MB.');
  let snapshot;
  try { snapshot = JSON.parse(fs.readFileSync(resolved, 'utf8')); } catch { throw Error('Backup is not valid JSON.'); }
  return verifySnapshot(snapshot);
}

function summary(counts) {
  return Object.entries(counts).map(([name, count]) => name + ': ' + count).join('\n');
}

async function main() {
  const [action, ...rest] = process.argv.slice(2);
  if (!action || !['export', 'verify', 'restore'].includes(action)) { usage(); process.exitCode = 2; return; }

  if (action === 'verify') {
    const file = rest[0];
    if (!file) { usage(); process.exitCode = 2; return; }
    const snapshot = readSnapshot(file);
    console.log('Integrity verified. Snapshot date: ' + snapshot.createdAt);
    console.log(summary(countRows(snapshot.tables)));
    return;
  }

  if (action === 'restore') {
    const file = rest[0];
    if (!file || !rest.includes('--confirm-restore')) throw Error('Restore requires a filename and --confirm-restore. Stop the staff app first.');
    const snapshot = readSnapshot(file);
    const pool = createPool();
    try {
      const safety = await exportDatabase(pool);
      const safetyFile = writeSnapshot(safety);
      console.log('Current database copied to ' + safetyFile);
      const result = await restoreDatabase(pool, snapshot);
      console.log('Restored ' + result.counts.fifth_requests + ' requests and ' + result.counts.fifth_staff_users + ' staff accounts from ' + path.resolve(file));
    } finally {
      await pool.end().catch(() => {});
    }
    return;
  }

  const outIndex = rest.indexOf('--out');
  const dir = outIndex >= 0 ? path.resolve(rest[outIndex + 1] || '') : backupDir();
  if (outIndex >= 0 && !rest[outIndex + 1]) throw Error('--out needs a directory.');
  const pool = createPool();
  try {
    const snapshot = await exportDatabase(pool);
    const file = writeSnapshot(snapshot, dir);
    console.log('Exported ' + Object.values(snapshot.counts).reduce((sum, count) => sum + count, 0) + ' rows from ' + Object.keys(snapshot.counts).length + ' tables to ' + file);
    console.log(summary(snapshot.counts));
  } finally {
    await pool.end().catch(() => {});
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Backup failed: ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { sslFor };
