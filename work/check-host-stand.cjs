const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ServiceStore } = require('../service-store.cjs');
const { localNow } = require('../reservation-validation.cjs');
const { ReservationRules } = require('../reservation-rules.cjs');
const { LEGACY_PLACEHOLDER_TABLE_IDS } = require('../host-store.cjs');

const floorSource = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'host-stand.js'), 'utf8');

const dir = fs.mkdtempSync(path.join(__dirname, 'store-test-host-'));
const file = path.join(dir, 'requests.json');
const today = localNow().slice(0, 10);
const tomorrow = new Date(Date.parse(today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
const table = (id) => store.host.get().tables.find((item) => item.id === id);

function reservation(overrides = {}) {
  return {
    id: 'RES-HOST0001',
    type: 'reservation',
    name: 'Host Test Guest',
    phone: '4035550199',
    note: 'Window if possible',
    status: 'confirmed',
    guests: 4,
    date: today,
    time: '19:00',
    tableCount: 1,
    durationMinutes: 120,
    source: 'staff',
    timezone: 'America/Edmonton',
    createdAt: Date.now() - 3600000,
    revision: 1,
    events: [{ action: 'created', at: Date.now() - 3600000 }],
    ...overrides,
  };
}

const store = new ServiceStore(file);

try {
  // Fifth Avenue seatmap: 15 main-floor tables, four right-wall booths, one
  // tatami room. Numbers follow the hand-drawn paper.
  const defaults = store.hostSnapshot(today);
  assert.equal(defaults.tables.length, 20);
  assert.equal(defaults.zones.length, 2);
  assert.equal(defaults.summary.openTables, 20);
  assert.equal(defaults.floorRevision, 0);
  assert.equal(table('TBL-1').seats, 6);
  assert.equal(table('TBL-2').seats, 1);
  assert.equal(table('TBL-5').seats, 2);
  assert.equal(table('TBL-10').seats, 4);
  assert.equal(table('TBL-13').seats, 6);
  assert.equal(table('TBL-15').seats, 2);
  assert.equal(table('TBL-19').seats, 6);
  assert.equal(table('TBL-19').zone, 'Main Floor');
  assert.equal(table('TBL-20').name, 'Tatami');
  assert.equal(table('TBL-20').zone, 'Tatami');
  // The rendered floor keeps the hand-drawn arrangement, not a generic grid.
  // 5-8 sit in a tighter row either side of the door; 9-12 are aligned in one
  // vertical line (x=47) at the centre.
  assert.ok(floorSource.includes('"TBL-5": { x: 20.5, y: 16'), 'Tables 5-8 sit in a tighter row either side of the door.');
  assert.ok(floorSource.includes('"TBL-9": { x: 47, y: 40'), 'Table 9 anchors the centre column.');
  assert.ok(floorSource.includes('"TBL-10": { x: 47, y: 54'), 'Table 10 aligns with 9, uniform vertical spacing.');
  assert.ok(floorSource.includes('"TBL-11": { x: 47, y: 65.75'), 'Table 11 aligns with 9, uniform vertical spacing.');
  assert.ok(floorSource.includes('"TBL-12": { x: 47, y: 75.25'), 'Table 12 aligns with 9, uniform vertical spacing.');
  assert.ok(floorSource.includes('"TBL-16": { x: 80, y: 64'), 'Booths 16-19 share one x line, uniformly spaced.');
  assert.ok(floorSource.includes('"TBL-1": { x: 24, y: 77.25'), 'Table 1 shares the left column, at the bottom.');
  assert.ok(floorSource.includes('"TBL-20": { x: 8, y: 25.5'), 'The tatami room runs down the left wall.');

  const layout = store.hostUpdateLayout({
    revision: 0,
    zones: ['Window', 'Dining Room', 'Bar'],
    tables: [
      { id: 'TBL-W1', name: 'W1', seats: 2, zone: 'Window', active: true },
      { id: 'TBL-W2', name: 'W2', seats: 2, zone: 'Window', active: true },
      { id: 'TBL-D5', name: 'D5', seats: 4, zone: 'Dining Room', active: true },
      { id: 'TBL-D6', name: 'D6', seats: 5, zone: 'Dining Room', active: true },
      { id: 'TBL-B1', name: 'B1', seats: 1, zone: 'Bar', active: true },
    ],
  });
  assert.equal(layout.revision, 1);
  assert.equal(layout.tables.length, 5);
  assert.equal(table('TBL-D6').seats, 5);
  assert.throws(() => store.hostUpdateLayout({ revision: 0, zones: ['Window'], tables: [] }), /changed in another tab/);
  assert.throws(() => store.hostUpdateLayout({ revision: 1, zones: ['Window', 'Window'], tables: [{ id: 'X', name: 'X', seats: 2, zone: 'Window' }] }), /unique/);

  // Waitlist: create, quote, seat a combination, finish and clean.
  const walkin = store.hostAddWaitlist({ name: 'Walk In', phone: '4035550101', guests: 4, quotedMinutes: 20 });
  assert.equal(walkin.status, 'waiting');
  assert.equal(walkin.date, today);
  assert.equal(store.host.get().waitlist.length, 1);
  const quoted = store.hostUpdateWaitlist(walkin.id, { revision: 1, action: 'quote', quotedMinutes: 25 });
  assert.equal(quoted.quotedMinutes, 25);
  assert.equal(quoted.revision, 2);
  assert.throws(() => store.hostUpdateWaitlist(walkin.id, { revision: 1, action: 'quote', quotedMinutes: 10 }), /another tab/);
  assert.throws(() => store.hostUpdateWaitlist(walkin.id, { revision: 2, action: 'seat', tableIds: ['TBL-B1'] }), /seat 1.*4 guests/);
  const seatedWalkin = store.hostUpdateWaitlist(walkin.id, { revision: 2, action: 'seat', tableIds: ['TBL-W1', 'TBL-W2'] });
  assert.equal(seatedWalkin.status, 'seated');
  assert.deepEqual(seatedWalkin.tableIds, ['TBL-W1', 'TBL-W2']);
  assert.ok(seatedWalkin.seatedAt);
  assert.throws(() => store.hostUpdateWaitlist(walkin.id, { revision: 3, action: 'seat', tableIds: ['TBL-D5'] }), /already been seated/);

  let snap = store.hostSnapshot(today);
  assert.equal(snap.tables.find((item) => item.id === 'TBL-W1').status, 'seated');
  assert.equal(snap.tables.find((item) => item.id === 'TBL-W1').party.name, 'Walk In');
  assert.equal(snap.tables.find((item) => item.id === 'TBL-W1').party.tableIds.length, 2);
  assert.equal(snap.summary.seatedParties, 1);
  assert.equal(snap.summary.guestsSeated, 4);
  assert.equal(snap.summary.openTables, 3);

  // The same table cannot be seated twice.
  const guest = reservation();
  store.commit([guest, ...store.list()]);
  assert.throws(() => store.update(guest.id, { action: 'seat_reservation', revision: 1, tableIds: ['TBL-W1'] }), /occupied|seat 2/);
  assert.throws(() => store.update(guest.id, { action: 'seat_reservation', revision: 1, tableIds: ['TBL-B1'] }), /seat 1.*4 guests/);
  assert.throws(() => store.update(guest.id, { action: 'seat_reservation', revision: 1, tableIds: ['TBL-D5', 'TBL-D5'] }), /valid tables/);

  // Dirty tables cannot be seated until cleaned.
  store.hostSetTableDirty('TBL-D6', true);
  assert.throws(() => store.update(guest.id, { action: 'seat_reservation', revision: 1, tableIds: ['TBL-D6'] }), /needs to be cleaned/);
  store.hostSetTableDirty('TBL-D6', false);

  const seated = store.update(guest.id, { action: 'seat_reservation', revision: 1, tableIds: ['TBL-D5'] });
  assert.equal(seated.status, 'seated');
  assert.equal(seated.revision, 2);
  assert.deepEqual(seated.tableIds, ['TBL-D5']);
  assert.ok(seated.arrivedAt, 'seating records arrival when the guest was not marked arrived first');
  assert.ok(seated.seatedAt);
  assert.throws(() => store.hostSetTableDirty('TBL-D5', true), /still occupied/);
  assert.throws(() => store.hostUpdateLayout({ revision: store.host.get().revision, zones: ['Window', 'Dining Room', 'Bar'], tables: [{ id: 'TBL-W1', name: 'W1', seats: 2, zone: 'Window' }] }), /occupied/);

  const moved = store.update(guest.id, { action: 'move_reservation', revision: 2, tableIds: ['TBL-D6'] });
  assert.equal(moved.revision, 3);
  assert.deepEqual(moved.tableIds, ['TBL-D6']);

  const completed = store.update(guest.id, { action: 'complete_reservation', revision: 3 });
  assert.equal(completed.status, 'completed');
  assert.ok(completed.completedAt);
  snap = store.hostSnapshot(today);
  assert.equal(snap.tables.find((item) => item.id === 'TBL-D6').status, 'dirty');
  assert.equal(snap.tables.find((item) => item.id === 'TBL-D5').status, 'open');
  assert.equal(snap.summary.dirtyTables, 1);
  assert.equal(snap.summary.seatedParties, 1, 'only the walk-in remains seated');
  store.hostSetTableDirty('TBL-D6', false);

  // Capacity planning counts seated parties and their actual table combination.
  const rules = new ReservationRules(path.join(dir, 'rules-test.json'));
  rules.update({
    revision: 0,
    totalTables: 2,
    walkInTables: 0,
    durationMinutes: 120,
    noShowMinutes: 15,
    hours: rules.get().hours,
  });
  const seatTime = localNow(seated.seatedAt).slice(11, 16);
  const candidate = { date: today, time: seatTime, tableCount: 1 };
  const oneSeated = rules.check(candidate, [seated]);
  assert.equal(oneSeated.otherTablesAtPeak, 1, 'a seated party occupies its table combination');
  assert.doesNotMatch(oneSeated.warnings.join(' '), /capacity/);
  const twoSeated = rules.check(candidate, [seated, { ...seated, id: 'RES-SEAT2', tableIds: ['TBL-A', 'TBL-B'], tableCount: 1 }]);
  assert.equal(twoSeated.otherTablesAtPeak, 3, 'combined tables count toward capacity');
  assert.equal(twoSeated.allowed, false);
  assert.match(twoSeated.warnings.join(' '), /capacity/);
  const finished = rules.check(candidate, [{ ...seated, status: 'completed' }]);
  assert.equal(finished.otherTablesAtPeak, 0);
  assert.equal(rules.expired({ ...seated, status: 'seated' }), false);

  // Tomorrow's bookings cannot be seated from today's floor.
  const future = reservation({ id: 'RES-FUTURE01', date: tomorrow, time: '19:00', revision: 1 });
  store.commit([future, ...store.list()]);
  assert.throws(() => store.update(future.id, { action: 'seat_reservation', revision: 1, tableIds: ['TBL-D5'] }), /today/);

  // Finish the wait-in; both combined tables need cleaning.
  const finishedWalkin = store.hostUpdateWaitlist(walkin.id, { revision: 3, action: 'complete' });
  assert.equal(finishedWalkin.status, 'completed');
  snap = store.hostSnapshot(today);
  assert.equal(snap.tables.find((item) => item.id === 'TBL-W1').status, 'dirty');
  assert.equal(snap.tables.find((item) => item.id === 'TBL-W2').status, 'dirty');
  store.hostSetTableDirty('TBL-W1', false);
  store.hostSetTableDirty('TBL-W2', false);

  // Removing a waiting walk-in keeps its audit trail.
  const second = store.hostAddWaitlist({ name: 'Second Walk In', phone: '4035550102', guests: 2 });
  const removed = store.hostUpdateWaitlist(second.id, { revision: 1, action: 'remove', reason: 'Guest left.' });
  assert.equal(removed.status, 'cancelled');
  assert.equal(removed.cancellationReason, 'Guest left.');
  assert.equal(removed.events.at(-1).action, 'remove');
  assert.throws(() => store.hostUpdateWaitlist(second.id, { revision: 2, action: 'seat', tableIds: ['TBL-D5'] }), /already been seated or removed/);

  // The floor, waitlist and dirty state survive a restart.
  const reopened = new ServiceStore(file);
  const persisted = reopened.host.get();
  assert.ok(persisted.revision > 1);
  assert.equal(persisted.tables.length, 5);
  assert.ok(persisted.waitlist.some((entry) => entry.id === walkin.id && entry.status === 'completed'));
  assert.equal(persisted.waitlist.find((entry) => entry.id === second.id).status, 'cancelled');

  // The untouched 30-table demo floor is replaced by the real seatmap once.
  const migrationDir = fs.mkdtempSync(path.join(__dirname, 'store-test-floor-'));
  const legacyTables = LEGACY_PLACEHOLDER_TABLE_IDS.map((id) => ({
    id,
    name: id.replace('TBL-', ''),
    seats: 2,
    zone: 'Window',
    shape: 'auto',
    active: true,
    dirty: false,
    dirtyAt: null,
  }));
  fs.writeFileSync(
    path.join(migrationDir, 'host-state.json'),
    JSON.stringify({ revision: 0, zones: ['Window'], tables: legacyTables, waitlist: [], updatedAt: null })
  );
  const migrated = new ServiceStore(path.join(migrationDir, 'requests.json'));
  assert.equal(migrated.host.get().tables.length, 30);
  migrated.ready();
  assert.equal(migrated.host.get().tables.length, 20);
  assert.equal(migrated.host.get().tables.find((item) => item.id === 'TBL-20').name, 'Tatami');
  assert.deepEqual(migrated.host.get().zones, ['Main Floor', 'Tatami']);
  fs.rmSync(migrationDir, { recursive: true, force: true });

  // A guest actually seated on a placeholder table is never displaced.
  const seatedDir = fs.mkdtempSync(path.join(__dirname, 'store-test-floor-seated-'));
  fs.writeFileSync(
    path.join(seatedDir, 'host-state.json'),
    JSON.stringify({ revision: 0, zones: ['Window'], tables: legacyTables, waitlist: [], updatedAt: null })
  );
  const seatedStore = new ServiceStore(path.join(seatedDir, 'requests.json'));
  seatedStore.records = [{ id: 'RES-SEATED', type: 'reservation', status: 'seated', tableIds: ['TBL-D1'] }];
  seatedStore.ready();
  assert.equal(seatedStore.host.get().tables.length, 30);
  assert.equal(seatedStore.host.get().tables.some((item) => item.id === 'TBL-1'), false);
  fs.rmSync(seatedDir, { recursive: true, force: true });

  // A stale confirmed booking on an old table must not freeze the floor.
  const staleDir = fs.mkdtempSync(path.join(__dirname, 'store-test-floor-stale-'));
  fs.writeFileSync(
    path.join(staleDir, 'host-state.json'),
    JSON.stringify({ revision: 0, zones: ['Window'], tables: legacyTables, waitlist: [], updatedAt: null })
  );
  const staleStore = new ServiceStore(path.join(staleDir, 'requests.json'));
  staleStore.records = [{ id: 'RES-STALE', type: 'reservation', status: 'confirmed', tableIds: ['TBL-D1'] }];
  staleStore.ready();
  assert.equal(staleStore.host.get().tables.length, 20);
  fs.rmSync(staleDir, { recursive: true, force: true });

  console.log('PASS: host floor layout, table combinations, drag seating model, turn state, waitlist, persistence and capacity');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
