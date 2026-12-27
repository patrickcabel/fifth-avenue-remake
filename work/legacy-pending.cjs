const crypto = require('node:crypto');

// New reservations are confirmed automatically, so tests that still exercise
// the accept/decline path insert a record that predates that rule.
function insertPending(store, input) {
  const now = Date.now();
  const record = {
    id: 'RES-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
    type: 'reservation',
    name: input.name,
    phone: input.phone,
    note: input.note || '',
    status: 'pending',
    guests: input.guests,
    date: input.date,
    time: input.time,
    tableCount: input.tableCount ?? 1,
    durationMinutes: input.durationMinutes || 120,
    source: input.source || 'staff',
    timezone: 'America/Edmonton',
    createdAt: now,
    revision: 1,
    events: [{ action: 'created', at: now }],
  };
  if (input.email) record.email = input.email;
  store.commit([record, ...store.list()]);
  return store.list().find(request => request.id === record.id);
}

module.exports = { insertPending };
