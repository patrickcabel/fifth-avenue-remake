// Regression coverage for the PostgreSQL backend, using a fake pool so the
// suite runs without a live database. It pins the bugs that broke the live
// service: a Promise where a pool was expected, writes that never reached the
// database, and non-parameterised SQL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {ServiceStore} = require('../service-store.cjs');
const {NotificationOutbox} = require('../notification-outbox.cjs');
const {StaffAuth} = require('../staff-auth.cjs');
const {SCHEMA, createPool, closeDatabase} = require('../database.cjs');

const COLUMNS = 36;

class FakePool {
  constructor(data = {}) {
    this.data = { requests: [], events: [], outbox: [], menu: [], pickup: [], rules: [], ...data };
    this.calls = [];
    this.inserted = {};
  }
  async query(sql, params = []) {
    this.calls.push({ sql, params });
    const flat = String(sql).replace(/\s+/g, ' ').trim();
    if (/^INSERT INTO fifth_requests/i.test(flat)) { this.inserted.requests = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_request_events/i.test(flat)) { this.inserted.events = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_outbox/i.test(flat)) { this.inserted.outbox = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_staff_users/i.test(flat)) { this.inserted.staff = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_staff_account/i.test(flat)) { this.inserted.account = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_menu_items/i.test(flat)) { this.inserted.menu = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_pickup_settings/i.test(flat)) { this.inserted.pickup = { sql, params }; return { rows: [] }; }
    if (/^INSERT INTO fifth_reservation_rules/i.test(flat)) { this.inserted.rules = { sql, params }; return { rows: [] }; }
    if (/FROM fifth_requests/i.test(flat)) return { rows: this.data.requests };
    if (/FROM fifth_request_events/i.test(flat)) return { rows: this.data.events };
    if (/FROM fifth_outbox/i.test(flat)) return { rows: this.data.outbox };
    if (/FROM fifth_staff_users/i.test(flat)) return { rows: this.data.staff || [] };
    if (/FROM fifth_staff_account/i.test(flat)) return { rows: this.data.account || [] };
    if (/FROM fifth_menu_items/i.test(flat)) return { rows: this.data.menu };
    if (/FROM fifth_pickup_settings/i.test(flat)) return { rows: this.data.pickup };
    if (/FROM fifth_reservation_rules/i.test(flat)) return { rows: this.data.rules };
    return { rows: [] };
  }
  async connect() { return { query: (sql, params) => this.query(sql, params), release() {} }; }
}

const orderInput = { type: 'order', mode: 'Pickup', name: 'Live Guest', phone: '555-0101', items: [{ menuId: 'sushi-rolls-1', qty: 1 }] };

async function main() {
  const quiet = console.error;
  console.error = () => {};
  try {
    // 1. The pool must be usable the moment it is created.
    const pool = createPool('postgres://user:pass@127.0.0.1:5432/test');
    assert.equal(pool instanceof Promise, false, 'createPool must return a pool, not a Promise');
    assert.equal(typeof pool.query, 'function', 'pool.query must exist immediately');
    await closeDatabase();

    // 2. Schema must keep the reserved keyword out and cover every table used.
    assert.ok(!/\bto\s+(TEXT|JSONB)\b/i.test(SCHEMA), 'schema must not use "to" as a column name');
    assert.ok(/CREATE TABLE IF NOT EXISTS fifth_pickup_settings/i.test(SCHEMA), 'pickup settings table is required');
    assert.ok(/items\s+JSONB/i.test(SCHEMA), 'requests must persist order items');
    assert.ok(/subtotal\s+INTEGER/i.test(SCHEMA), 'requests must persist the order subtotal');
    assert.ok(/ALTER TABLE fifth_requests ADD COLUMN IF NOT EXISTS items/i.test(SCHEMA), 'existing databases need the items column added');

    // 3. Writes must update in-memory state and reach the database.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fifth-pg-'));
    const fake = new FakePool();
    const store = new ServiceStore(path.join(dir, 'requests.json'), { backend: 'postgres', pool: fake });
    await store.ready();
    assert.equal(store.health().backend, 'postgres');
    assert.equal(store.health().ready, true);

    const order = store.create(orderInput);
    assert.equal(store.list().length, 1, 'create must update the in-memory list');
    assert.equal(store.list()[0].id, order.id);
    await store.flush();
    assert.ok(fake.inserted.requests, 'create must write to fifth_requests');
    assert.ok(fake.inserted.requests.sql.includes('$1'), 'writes must use bound parameters');
    assert.equal(fake.inserted.requests.params.length, COLUMNS);
    assert.ok(fake.inserted.requests.params.includes(order.id));
    assert.ok(!fake.inserted.requests.sql.includes("''"), 'writes must not interpolate empty strings for NULL');
    assert.match(fake.inserted.requests.sql, /^INSERT INTO fifth_requests \(id, type, name, .*revision\) VALUES \(\$1, \$2, .*\$36\)$/, 'request insert must bind every column');
    assert.ok(!fake.inserted.requests.params.includes(undefined), 'bound parameters must never be undefined');
    assert.equal(JSON.parse(fake.inserted.requests.params[30])[0].menuId, 'sushi-rolls-1', 'items must be stored as JSON');
    assert.ok(fake.inserted.events, 'request events must be written');
    assert.equal(fake.inserted.events.params[0], order.id);

    // 4. A reload must reconstruct records, events and numeric fields.
    const fake2 = new FakePool({
      requests: [{
        id: 'RES-ABCD1234', type: 'reservation', name: 'Stored Guest', phone: '5550102', email: null, note: '',
        status: 'confirmed', guests: 4, date: '2026-12-05', time: '19:00', table_count: 2, duration_minutes: 120,
        mode: null, minutes: null, address: null, vapi_call_id: 'call-1', request_key: null, fingerprint: null,
        confirmed_at: '1765000000000', accepted_at: '1765000000000', ready_at: null, arrived_at: null, no_show_at: null,
        cancelled_at: null, cancellation_reason: null, notified: null, source: 'vapi', timezone: 'America/Edmonton',
        reason: null, subtotal: null, items: null, marked_ready_at: null, collected_at: null,
        created_at: '1764000000000', updated_at: null, revision: 2,
      }],
      events: [
        { request_id: 'RES-ABCD1234', action: 'created', at: '1764000000000', actor: null, actor_code: null, reason: null, minutes: null, payload: { action: 'created', at: 1764000000000 } },
        { request_id: 'RES-ABCD1234', action: 'accept', at: '1765000000000', actor: null, actor_code: null, reason: null, minutes: null, payload: null },
      ],
    });
    const reloaded = new ServiceStore(path.join(dir, 'requests2.json'), { backend: 'postgres', pool: fake2 });
    await reloaded.ready();
    const stored = reloaded.list()[0];
    assert.equal(stored.id, 'RES-ABCD1234');
    assert.equal(typeof stored.createdAt, 'number', 'BIGINT columns must be parsed back to numbers');
    assert.equal(stored.guests, 4);
    assert.equal(stored.tableCount, 2);
    assert.equal(stored.confirmedAt, 1765000000000);
    assert.equal(stored.events.length, 2);
    assert.equal(stored.events[0].action, 'created');
    assert.equal(stored.events[1].action, 'accept');

    // 5. Outbox rows keep the recipient payload as JSON.
    const fake3 = new FakePool();
    const outbox = new NotificationOutbox(path.join(dir, 'notifications.json'), { backend: 'postgres', pool: fake3 });
    await outbox.ready();
    outbox.enqueue({ request: { id: 'ORD-1', type: 'order', name: 'Guest', phone: '5550101' }, kind: 'order_accepted', message: { kind: 'order_accepted' } });
    await outbox.flush();
    assert.ok(fake3.inserted.outbox, 'outbox must persist');
    assert.equal(fake3.inserted.outbox.params.length, 13);
    assert.deepEqual(JSON.parse(fake3.inserted.outbox.params[4]), { name: 'Guest', phone: '5550101', email: '' });
    assert.deepEqual(JSON.parse(fake3.inserted.outbox.params[5]), { kind: 'order_accepted' });

    // 6. Staff accounts must survive a restart too.
    const fake4 = new FakePool();
    const auth = new StaffAuth(path.join(dir, 'staff-account.json'), { backend: 'postgres', pool: fake4 });
    await auth.ready();
    assert.equal(auth.configured(), false);
    auth.setupCode('Live Manager', '1234', '567');
    await auth.flush();
    assert.ok(fake4.inserted.staff, 'staff accounts must persist to Postgres');
    assert.equal(fake4.inserted.staff.params[2], '1234');
    assert.ok(auth.loginCode('1234', '567'), 'the created code must sign in');

    const fake5 = new FakePool({
      staff: [{ id: 'u-1', name: 'Stored Manager', code: '4321', role: 'manager', active: true, revision: 1, salt: 'salt', hash: 'hash', created_at: '1764000000000' }],
    });
    const reloadedAuth = new StaffAuth(path.join(dir, 'staff-account2.json'), { backend: 'postgres', pool: fake5 });
    await reloadedAuth.ready();
    assert.equal(reloadedAuth.configured(), true, 'stored staff codes must load after a restart');
    assert.equal(reloadedAuth.codes.list()[0].code, '4321');

    // 7. A broken database degrades to memory and reports it.
    const broken = new FakePool();
    broken.query = async () => { throw new Error('connection refused'); };
    const degraded = new ServiceStore(path.join(dir, 'requests3.json'), { backend: 'postgres', pool: broken });
    await degraded.ready();
    assert.equal(degraded.health().ready, false);
    assert.equal(degraded.health().degraded, true);
    degraded.create(orderInput);
    await assert.rejects(() => degraded.flush(), /connection refused/, 'flush must surface a failed write');
    assert.equal(degraded.list().length, 1, 'in-memory state must survive a failed write');

    console.log('PASS: postgres pool, parameterised writes, in-memory consistency, reload, outbox payloads, staff persistence, degraded mode');
  } finally {
    console.error = quiet;
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
