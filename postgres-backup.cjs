const crypto = require('node:crypto');

// Versioned, table-complete JSON snapshots. The format is intentionally plain
// so a backup can be inspected, hashed, and restored without pg_dump installed.
const FORMAT = 'fifth-avenue-postgres-backup-v1';

// Column allowlists keep restore SQL free of identifiers from an uploaded file.
// Missing columns are allowed so older snapshots keep restoring after a schema
// addition; unknown columns are rejected.
const TABLES = [
  { name: 'fifth_requests', order: 'created_at, id', columns: ['id', 'type', 'name', 'phone', 'email', 'note', 'status', 'guests', 'date', 'time', 'table_count', 'duration_minutes', 'mode', 'minutes', 'address', 'vapi_call_id', 'request_key', 'fingerprint', 'confirmed_at', 'accepted_at', 'ready_at', 'arrived_at', 'no_show_at', 'cancelled_at', 'cancellation_reason', 'notified', 'source', 'timezone', 'reason', 'subtotal', 'items', 'marked_ready_at', 'collected_at', 'created_at', 'updated_at', 'revision', 'confirmation_number', 'preparing_at', 'seated_at', 'completed_at', 'table_ids'] },
  { name: 'fifth_request_events', order: 'id', columns: ['id', 'request_id', 'action', 'at', 'actor', 'actor_code', 'actor_id', 'reason', 'minutes', 'payload'] },
  { name: 'fifth_order_items', order: 'id', columns: ['id', 'request_id', 'menu_id', 'name', 'qty', 'price', 'note'] },
  { name: 'fifth_menu_items', order: 'id', columns: ['id', 'name', 'price', 'available', 'revision'] },
  { name: 'fifth_outbox', order: 'created_at, id', columns: ['id', 'request_id', 'kind', 'channel', 'recipient', 'message', 'status', 'attempts', 'max_attempts', 'created_at', 'updated_at', 'sent_at', 'last_error'] },
  { name: 'fifth_pickup_settings', columns: ['id', 'paused', 'revision'] },
  { name: 'fifth_reservation_rules', columns: ['id', 'revision', 'total_tables', 'walk_in_tables', 'duration_minutes', 'no_show_minutes', 'hours', 'default_hours_applied'] },
  { name: 'fifth_host_state', columns: ['id', 'revision', 'state'] },
  { name: 'fifth_staff_users', order: 'code', columns: ['id', 'name', 'code', 'role', 'active', 'revision', 'salt', 'hash', 'created_at'] },
  { name: 'fifth_staff_account', columns: ['id', 'username', 'salt', 'hash'] },
];

const COLUMN_SETS = new Map(TABLES.map((table) => [table.name, new Set(table.columns)]));
const INSERT_ORDER = [
  'fifth_requests',
  'fifth_request_events',
  'fifth_order_items',
  'fifth_menu_items',
  'fifth_outbox',
  'fifth_pickup_settings',
  'fifth_reservation_rules',
  'fifth_host_state',
  'fifth_staff_users',
  'fifth_staff_account',
];
const DELETE_ORDER = [
  'fifth_request_events',
  'fifth_order_items',
  'fifth_outbox',
  'fifth_requests',
  'fifth_menu_items',
  'fifth_pickup_settings',
  'fifth_reservation_rules',
  'fifth_host_state',
  'fifth_staff_users',
  'fifth_staff_account',
];

function checksum(tables) {
  return crypto.createHash('sha256').update(JSON.stringify(tables)).digest('hex');
}

function countRows(tables) {
  const counts = {};
  for (const table of TABLES) counts[table.name] = Array.isArray(tables[table.name]) ? tables[table.name].length : 0;
  return counts;
}

function verifySnapshot(snapshot) {
  if (!snapshot || snapshot.format !== FORMAT) throw Error('Unsupported backup format.');
  if (!Number.isFinite(Date.parse(snapshot.createdAt))) throw Error('Backup has an invalid creation date.');
  if (!snapshot.tables || typeof snapshot.tables !== 'object' || Array.isArray(snapshot.tables)) throw Error('Backup has no table data.');
  const names = Object.keys(snapshot.tables);
  if (names.length !== TABLES.length || names.some((name) => !COLUMN_SETS.has(name))) throw Error('Backup tables do not match this version.');
  for (const table of TABLES) {
    const rows = snapshot.tables[table.name];
    if (!Array.isArray(rows)) throw Error('Backup table ' + table.name + ' is invalid.');
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Backup contains an invalid row in ' + table.name + '.');
      const unknown = Object.keys(row).find((column) => !COLUMN_SETS.get(table.name).has(column));
      if (unknown) throw Error('Backup contains an unknown column ' + unknown + ' in ' + table.name + '.');
    }
  }
  const counts = countRows(snapshot.tables);
  if (snapshot.counts && JSON.stringify(snapshot.counts) !== JSON.stringify(counts)) throw Error('Backup row counts do not match its table data.');
  if (typeof snapshot.sha256 !== 'string' || snapshot.sha256 !== checksum(snapshot.tables)) throw Error('Backup integrity check failed.');
  return snapshot;
}

async function exportDatabase(pool, now = new Date()) {
  const client = await pool.connect();
  try {
    // One read-only snapshot so orders written during the export cannot produce
    // a half-updated request/event pair.
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = {};
    for (const table of TABLES) {
      const result = await client.query('SELECT * FROM ' + table.name + (table.order ? ' ORDER BY ' + table.order : ''));
      tables[table.name] = result.rows;
    }
    await client.query('COMMIT');
    return {
      format: FORMAT,
      createdAt: now.toISOString(),
      tables,
      counts: countRows(tables),
      sha256: checksum(tables),
    };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may already be gone */ }
    throw error;
  } finally {
    client.release();
  }
}

function encodeValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

function quoteIdentifier(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw Error('Invalid column name in backup.');
  return '"' + name + '"';
}

async function insertRows(client, table, rows) {
  if (!rows.length) return;
  const allowed = COLUMN_SETS.get(table.name);
  const columns = Object.keys(rows[0]);
  if (!columns.length) throw Error('Backup table ' + table.name + ' has no columns.');
  if (columns.some((column) => !allowed.has(column))) throw Error('Backup table ' + table.name + ' has an unknown column.');
  for (const row of rows) {
    if (Object.keys(row).length !== columns.length || columns.some((column) => !(column in row))) {
      throw Error('Backup table ' + table.name + ' has inconsistent rows.');
    }
  }
  const perRow = columns.length;
  const chunkSize = Math.max(1, Math.floor(60000 / perRow));
  for (let start = 0; start < rows.length; start += chunkSize) {
    const slice = rows.slice(start, start + chunkSize);
    const values = [];
    const tuples = slice.map((row) => {
      const placeholders = columns.map((column) => {
        values.push(encodeValue(row[column]));
        return '$' + values.length;
      });
      return '(' + placeholders.join(', ') + ')';
    });
    await client.query(
      'INSERT INTO ' + table.name + ' (' + columns.map(quoteIdentifier).join(', ') + ') VALUES ' + tuples.join(', '),
      values
    );
  }
}

async function resetSequence(client, table) {
  const result = await client.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM ' + table);
  const max = Number(result.rows[0] && result.rows[0].max_id) || 0;
  await client.query("SELECT setval(pg_get_serial_sequence($1, 'id'), $2, $3)", [table, Math.max(max, 1), max > 0]);
}

async function restoreDatabase(pool, snapshot) {
  verifySnapshot(snapshot);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const name of DELETE_ORDER) await client.query('DELETE FROM ' + name);
    for (const name of INSERT_ORDER) await insertRows(client, TABLES.find((table) => table.name === name), snapshot.tables[name]);
    await resetSequence(client, 'fifth_request_events');
    await resetSequence(client, 'fifth_order_items');
    await client.query('COMMIT');
    return { restoredAt: new Date().toISOString(), counts: countRows(snapshot.tables) };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may already be gone */ }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  FORMAT,
  TABLES,
  exportDatabase,
  verifySnapshot,
  restoreDatabase,
  checksum,
  countRows,
};
