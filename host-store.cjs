const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WriteQueue } = require('./write-queue.cjs');
const { localNow } = require('./reservation-validation.cjs');

const FIFTH_AVENUE_FLOOR = {
  zones: ['Main Floor', 'Tatami'],
  tables: [
    // The hand-drawn seatmap, read upright: door at the top, kitchen at the
    // bottom right, tatami room down the left wall. 5–8 sit by the door, 9–11
    // and 13–15 flank the centre aisle, 1–4 run up the left column, 12 is below
    // the aisle, 16–19 line the right wall, and the tatami room is 20.
    { id: 'TBL-1', name: '1', seats: 6, zone: 'Main Floor', shape: 'booth' },
    { id: 'TBL-2', name: '2', seats: 1, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-3', name: '3', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-4', name: '4', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-5', name: '5', seats: 2, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-6', name: '6', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-7', name: '7', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-8', name: '8', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-9', name: '9', seats: 6, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-10', name: '10', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-11', name: '11', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-12', name: '12', seats: 2, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-13', name: '13', seats: 6, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-14', name: '14', seats: 4, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-15', name: '15', seats: 2, zone: 'Main Floor', shape: 'square' },
    { id: 'TBL-16', name: '16', seats: 6, zone: 'Main Floor', shape: 'booth' },
    { id: 'TBL-17', name: '17', seats: 6, zone: 'Main Floor', shape: 'booth' },
    { id: 'TBL-18', name: '18', seats: 6, zone: 'Main Floor', shape: 'booth' },
    { id: 'TBL-19', name: '19', seats: 6, zone: 'Main Floor', shape: 'booth' },
    { id: 'TBL-20', name: 'Tatami', seats: 20, zone: 'Tatami', shape: 'square' },
  ],
};

const DEFAULT_ZONES = FIFTH_AVENUE_FLOOR.zones;
const TABLE_SHAPES = ['auto', 'round', 'hex', 'square', 'booth'];

// The original demo inventory. ServiceStore swaps it for the real seatmap the
// first time it starts, as long as nobody is seated at a placeholder table.
const LEGACY_PLACEHOLDER_TABLE_IDS = [
  'TBL-B1', 'TBL-B2', 'TBL-B3', 'TBL-B4',
  'TBL-D1', 'TBL-D2', 'TBL-D3', 'TBL-D4', 'TBL-D5', 'TBL-D6', 'TBL-D7',
  'TBL-D8', 'TBL-D9', 'TBL-D10', 'TBL-D11', 'TBL-D12', 'TBL-D13', 'TBL-D14',
  'TBL-P1', 'TBL-P2', 'TBL-P3', 'TBL-P4',
  'TBL-V1', 'TBL-V2',
  'TBL-W1', 'TBL-W2', 'TBL-W3', 'TBL-W4', 'TBL-W5', 'TBL-W6',
].sort();

function table(id, name, seats, zone, shape = 'auto') {
  return { id, name, seats, zone, shape, active: true, dirty: false, dirtyAt: null };
}

function defaults() {
  return {
    revision: 0,
    zones: [...FIFTH_AVENUE_FLOOR.zones],
    tables: FIFTH_AVENUE_FLOOR.tables.map((item) => table(item.id, item.name, item.seats, item.zone, item.shape)),
    waitlist: [],
    updatedAt: null,
  };
}

function clone(value) {
  return structuredClone(value);
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function localDate(at = Date.now()) {
  return localNow(at).slice(0, 10);
}

function normalizeState(input) {
  const state = input && typeof input === 'object' ? input : {};
  const zones = Array.isArray(state.zones)
    ? [...new Set(state.zones.map((zone) => cleanText(zone, 40)).filter(Boolean))]
    : [...DEFAULT_ZONES];
  const tables = Array.isArray(state.tables)
    ? state.tables
        .filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
        .map((item) => ({
          id: item.id,
          name: cleanText(item.name, 20) || item.id,
          seats: Number.isInteger(item.seats) ? item.seats : 2,
          zone: cleanText(item.zone, 40) || zones[0] || 'Dining Room',
          shape: TABLE_SHAPES.includes(item.shape) ? item.shape : 'auto',
          active: item.active !== false,
          dirty: item.dirty === true,
          dirtyAt: Number.isFinite(Number(item.dirtyAt)) ? Number(item.dirtyAt) : null,
        }))
    : defaults().tables;
  return {
    revision: Number.isInteger(state.revision) ? state.revision : 0,
    zones: zones.length ? zones : [...DEFAULT_ZONES],
    tables: tables.length ? tables : defaults().tables,
    waitlist: Array.isArray(state.waitlist) ? state.waitlist.filter((entry) => entry && typeof entry === 'object') : [],
    updatedAt: Number.isFinite(Number(state.updatedAt)) ? Number(state.updatedAt) : null,
  };
}

class HostStore {
  constructor(file, options = {}) {
    this.file = file;
    this.backend = options.backend || 'json';
    this.pool =
      this.backend === 'postgres'
        ? options.pool || require('./database.cjs').createPool(process.env.DATABASE_URL)
        : null;
    this.value = fs.existsSync(file) ? normalizeState(JSON.parse(fs.readFileSync(file, 'utf8'))) : defaults();
    this.writes = new WriteQueue('Host stand');
    this.readyPromise = null;
  }

  ready() {
    if (this.backend !== 'postgres') return Promise.resolve(this);
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        try {
          const { rows } = await this.pool.query('SELECT state FROM fifth_host_state WHERE id = true');
          if (rows.length && rows[0].state) this.value = normalizeState(rows[0].state);
        } catch (error) {
          console.error('Host stand load failed: ' + error.message);
        }
        return this;
      })();
    }
    return this.readyPromise;
  }

  get() {
    return clone(this.value);
  }

  save(next) {
    this.value = normalizeState(next);
    const state = clone(this.value);
    if (this.backend === 'postgres') {
      this.writes.push(() =>
        this.pool.query(
          'INSERT INTO fifth_host_state (id, revision, state) VALUES (true, $1, $2) ON CONFLICT (id) DO UPDATE SET revision = $1, state = $2',
          [state.revision, JSON.stringify(state)]
        )
      );
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2));
    fs.renameSync(temporary, this.file);
  }

  updateLayout(input) {
    if (!input || typeof input !== 'object') throw Error('Invalid floor layout.');
    if (input.revision !== this.value.revision) {
      const error = Error('The floor layout changed in another tab. Reload before saving.');
      error.status = 409;
      throw error;
    }
    if (!Array.isArray(input.zones) || !input.zones.length || input.zones.length > 20) {
      throw Error('Add between 1 and 20 floor zones.');
    }
    const zones = [];
    for (const raw of input.zones) {
      const zone = cleanText(raw, 40);
      if (!zone || zones.includes(zone)) throw Error('Zone names must be unique and 1–40 characters.');
      zones.push(zone);
    }
    if (!Array.isArray(input.tables) || !input.tables.length || input.tables.length > 200) {
      throw Error('Add between 1 and 200 tables.');
    }
    const existing = new Map(this.value.tables.map((item) => [item.id, item]));
    const ids = new Set();
    const names = new Set();
    const tables = input.tables.map((raw) => {
      if (!raw || typeof raw !== 'object') throw Error('Invalid table.');
      const id = cleanText(raw.id, 40);
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || ids.has(id)) throw Error('Table IDs must be unique and use letters, numbers, dashes, or underscores.');
      ids.add(id);
      const name = cleanText(raw.name, 20);
      if (!name || names.has(name)) throw Error('Table names must be unique and 1–20 characters.');
      names.add(name);
      const seats = Number(raw.seats);
      if (!Number.isInteger(seats) || seats < 1 || seats > 30) throw Error('Table seats must be between 1 and 30.');
      const zone = cleanText(raw.zone, 40);
      if (!zones.includes(zone)) throw Error('Every table needs a configured zone.');
      const previous = existing.get(id);
      const shape = TABLE_SHAPES.includes(raw.shape) ? raw.shape : (previous ? previous.shape : 'auto');
      return {
        id,
        name,
        seats,
        zone,
        shape,
        active: raw.active !== false,
        dirty: previous ? previous.dirty : raw.dirty === true,
        dirtyAt: previous ? previous.dirtyAt : Number.isFinite(Number(raw.dirtyAt)) ? Number(raw.dirtyAt) : null,
      };
    });
    this.save({ ...this.value, revision: this.value.revision + 1, zones, tables, updatedAt: Date.now() });
    return this.get();
  }

  setTableDirty(id, dirty, at = Date.now()) {
    const table = this.value.tables.find((item) => item.id === id);
    if (!table) {
      const error = Error('Table not found.');
      error.status = 404;
      throw error;
    }
    table.dirty = dirty === true;
    table.dirtyAt = table.dirty ? at : null;
    this.save({ ...this.value, revision: this.value.revision + 1, updatedAt: at });
    return { ...table };
  }

  markTablesDirty(ids, at = Date.now()) {
    if (!Array.isArray(ids) || !ids.length) return;
    const wanted = new Set(ids);
    let changed = false;
    for (const table of this.value.tables) {
      if (wanted.has(table.id) && !table.dirty) {
        table.dirty = true;
        table.dirtyAt = at;
        changed = true;
      }
    }
    if (changed) this.save({ ...this.value, revision: this.value.revision + 1, updatedAt: at });
  }

  addWaitlist(input, context = {}) {
    if (!input || typeof input !== 'object') throw Error('Invalid walk-in.');
    const name = cleanText(input.name, 100);
    const phone = cleanText(input.phone, 25);
    if (!name) throw Error('Guest name is required.');
    if (!/^[+\d ()-]{7,25}$/.test(phone)) throw Error('A valid phone number is required.');
    const guests = Number(input.guests);
    if (!Number.isInteger(guests) || guests < 1 || guests > 30) throw Error('Choose a party size from 1 to 30.');
    const quotedMinutes = input.quotedMinutes === undefined ? 15 : Number(input.quotedMinutes);
    if (!Number.isInteger(quotedMinutes) || quotedMinutes < 0 || quotedMinutes > 180) {
      throw Error('Choose a wait of 0 to 180 minutes.');
    }
    const at = Date.now();
    let id;
    do {
      id = 'WLK-' + crypto.randomUUID().slice(0, 8).toUpperCase();
    } while (this.value.waitlist.some((entry) => entry.id === id));
    const entry = {
      id,
      name,
      phone,
      guests,
      note: cleanText(input.note, 500),
      quotedMinutes,
      status: 'waiting',
      date: localDate(at),
      createdAt: at,
      updatedAt: at,
      revision: 1,
      events: [{ action: 'created', at }],
    };
    if (context.actor) entry.events[0].actor = context.actor;
    const cutoff = new Date(Date.parse(localDate(at) + 'T12:00:00Z') - 14 * 86400000).toISOString().slice(0, 10);
    const waitlist = this.value.waitlist.filter((item) => item.date >= cutoff || item.status === 'waiting');
    this.save({ ...this.value, revision: this.value.revision + 1, waitlist: [entry, ...waitlist], updatedAt: at });
    return clone(entry);
  }

  updateWaitlist(id, input, context = {}) {
    const entry = this.value.waitlist.find((item) => item.id === id);
    if (!entry) {
      const error = Error('Walk-in not found.');
      error.status = 404;
      throw error;
    }
    if (!input || input.revision !== entry.revision) {
      const error = Error('This walk-in changed in another tab. Reload before saving.');
      error.status = 409;
      throw error;
    }
    const at = Date.now();
    const action = input.action;
    if (action === 'quote') {
      const quotedMinutes = Number(input.quotedMinutes);
      if (!Number.isInteger(quotedMinutes) || quotedMinutes < 0 || quotedMinutes > 180) {
        throw Error('Choose a wait of 0 to 180 minutes.');
      }
      entry.quotedMinutes = quotedMinutes;
    } else if (action === 'seat') {
      if (entry.status !== 'waiting') throw Error('This walk-in has already been seated or removed.');
      if (!Array.isArray(input.tableIds) || !input.tableIds.length) throw Error('Choose at least one table.');
      entry.status = 'seated';
      entry.seatedAt = at;
      entry.tableIds = [...input.tableIds];
    } else if (action === 'move') {
      if (entry.status !== 'seated') throw Error('Only a seated party can be moved.');
      if (!Array.isArray(input.tableIds) || !input.tableIds.length) throw Error('Choose at least one table.');
      entry.tableIds = [...input.tableIds];
    } else if (action === 'complete') {
      if (entry.status !== 'seated') throw Error('Only a seated party can finish a visit.');
      entry.status = 'completed';
      entry.completedAt = at;
    } else if (action === 'remove') {
      if (entry.status !== 'waiting') throw Error('Only a waiting walk-in can be removed.');
      entry.status = 'cancelled';
      entry.cancelledAt = at;
      entry.cancellationReason = cleanText(input.reason, 300) || 'Removed by host.';
    } else {
      throw Error('Unsupported walk-in action.');
    }
    entry.updatedAt = at;
    entry.revision += 1;
    entry.events.push({
      action,
      at,
      ...(context.actor ? { actor: context.actor } : {}),
      ...(input.tableIds ? { tableIds: [...input.tableIds] } : {}),
      ...(action === 'quote' ? { quotedMinutes: entry.quotedMinutes } : {}),
      ...(action === 'remove' ? { reason: entry.cancellationReason } : {}),
    });
    this.save({ ...this.value, revision: this.value.revision + 1, updatedAt: at });
    return clone(entry);
  }

  flush() {
    return this.backend === 'postgres' ? this.writes.flush() : Promise.resolve();
  }

  health() {
    return { pendingWrites: this.writes.pending, lastWriteError: this.writes.lastError };
  }
}

module.exports = {
  HostStore,
  defaults,
  localDate,
  DEFAULT_ZONES,
  FIFTH_AVENUE_FLOOR,
  LEGACY_PLACEHOLDER_TABLE_IDS,
};
