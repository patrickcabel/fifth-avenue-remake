const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {WriteQueue} = require('./write-queue.cjs');
const {withTransaction} = require('./database.cjs');

async function deliverToWebhook(entry) {
  const url = process.env.NOTIFICATION_WEBHOOK_URL;
  if (!url) throw new Error('Notification provider is not configured.');
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry }) });
  if (!response.ok) throw new Error('Delivery failed with status ' + response.status);
  return true;
}

const COLUMNS = 'id, request_id, kind, channel, recipient, message, status, attempts, max_attempts, created_at, updated_at, sent_at, last_error';

// Older deployments created these columns as TEXT, so accept either shape.
function asObject(value) {
  if (!value) return {};
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return {}; }
  }
  return value;
}

class NotificationOutbox {
  constructor(file, options = {}) {
    this.file = file;
    this.backend = options.backend || 'json';
    this.maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0 ? options.maxAttempts : 3;
    this.send = options.send || deliverToWebhook;
    this.pool = this.backend === 'postgres' ? (options.pool || require('./database.cjs').createPool(process.env.DATABASE_URL)) : null;
    this.records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    this.writes = new WriteQueue('Notification outbox');
    this.readyPromise = null;
  }

  ready() {
    if (this.backend !== 'postgres') return Promise.resolve(this);
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        try {
          const { rows } = await this.pool.query('SELECT ' + COLUMNS + ' FROM fifth_outbox ORDER BY created_at ASC');
          if (rows.length) this.records = rows.map(row => ({
            id: row.id,
            requestId: row.request_id,
            kind: row.kind,
            channel: row.channel,
            to: asObject(row.recipient),
            message: asObject(row.message),
            status: row.status,
            attempts: row.attempts,
            maxAttempts: row.max_attempts,
            createdAt: Number(row.created_at),
            updatedAt: row.updated_at === null ? null : Number(row.updated_at),
            sentAt: row.sent_at === null ? null : Number(row.sent_at),
            lastError: row.last_error,
          }));
        } catch (error) {
          console.error('Notification outbox load failed: ' + error.message);
        }
        return this;
      })();
    }
    return this.readyPromise;
  }

  list() { return structuredClone(this.records); }

  save() {
    if (this.backend === 'postgres') return this.writes.push(() => this.persist());
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.records, null, 2));
    fs.renameSync(temporary, this.file);
    return Promise.resolve();
  }

  async persist() {
    const records = this.records;
    await withTransaction(this.pool, async (client) => {
      await client.query('DELETE FROM fifth_outbox');
      if (!records.length) return;
      const values = [];
      const tuples = records.map(r => {
        const base = values.length;
        values.push(r.id, r.requestId, r.kind, r.channel, JSON.stringify(r.to ?? null), JSON.stringify(r.message ?? null), r.status, r.attempts, r.maxAttempts, r.createdAt, r.updatedAt ?? null, r.sentAt ?? null, r.lastError ?? null);
        return '(' + Array.from({ length: 13 }, (_, i) => '$' + (base + 1 + i)).join(', ') + ')';
      });
      await client.query('INSERT INTO fifth_outbox (' + COLUMNS + ') VALUES ' + tuples.join(', '), values);
    });
  }

  enqueue({ request, kind, channel, message }) {
    const entry = {
      id: 'NTF-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
      requestId: request ? request.id : null,
      kind: kind || 'customer_update',
      channel: channel || (request && request.type === 'order' ? 'sms' : 'email'),
      to: { name: request ? request.name : '', phone: request ? (request.phone || '') : '', email: request ? (request.email || '') : '' },
      message: message || {},
      status: 'queued',
      attempts: 0,
      maxAttempts: this.maxAttempts,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sentAt: null,
      lastError: null,
    };
    this.records.push(entry);
    this.save();
    return structuredClone(entry);
  }

  due() { return this.records.filter((r) => r.status === 'queued').sort((a, b) => a.createdAt - b.createdAt); }

  async run({ send = this.send } = {}) {
    const due = this.due();
    const sent = [];
    if (!due.length) return sent;
    for (const entry of due) {
      entry.attempts += 1;
      entry.updatedAt = Date.now();
      try {
        const delivered = await send(entry);
        if (!delivered) throw new Error('Delivery was not accepted.');
        entry.status = 'sent';
        entry.sentAt = Date.now();
        sent.push(entry);
      } catch (error) {
        entry.lastError = error && error.message ? error.message : 'Delivery failed.';
        entry.status = entry.attempts >= this.maxAttempts ? 'failed' : 'queued';
        entry.updatedAt = Date.now();
      }
    }
    await this.save();
    return sent;
  }

  flush() {
    return this.backend === 'postgres' ? this.writes.flush() : Promise.resolve();
  }
}
module.exports = { NotificationOutbox, deliverToWebhook };
