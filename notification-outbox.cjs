const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
async function deliverToWebhook(entry) {
  const url = process.env.NOTIFICATION_WEBHOOK_URL;
  if (!url) throw new Error('Notification provider is not configured.');
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entry }) });
  if (!response.ok) throw new Error('Delivery failed with status ' + response.status);
  return true;
}
class NotificationOutbox {
  constructor(file, options = {}) {
    this.file = file;
    this.backend = options.backend || 'json';
    this.maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0 ? options.maxAttempts : 3;
    this.send = options.send || deliverToWebhook;
    this.pool = this.backend === 'postgres' ? require('./database.cjs').createPool(process.env.DATABASE_URL) : null;
    this.records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  }
  list() { return structuredClone(this.records); }
  save() {
    if (this.backend === 'postgres') {
      const pool = this.pool;
      pool.query('DELETE FROM fifth_outbox');
      const insert = this.records.length ? 'INSERT INTO fifth_outbox (id, request_id, kind, channel, recipient, message, status, attempts, max_attempts, created_at, updated_at, sent_at, last_error) VALUES ' + this.records.map(r => '(' + [r.id,r.requestId,r.kind,r.channel,r.to,r.message,r.status,r.attempts,r.maxAttempts,r.createdAt,r.updatedAt,r.sentAt,r.lastError].map(v => v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : (typeof v === 'string' ? "'" + v.replace(/'/g, "''") + "'" : 'NULL')).join(',') + ')').join(',') + ';' : 'SELECT 1;';
      return pool.query(insert);
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.records, null, 2));
    fs.renameSync(temporary, this.file);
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
    this.save();
    return sent;
  }
}
module.exports = { NotificationOutbox, deliverToWebhook };
