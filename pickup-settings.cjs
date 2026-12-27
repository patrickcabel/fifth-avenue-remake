const fs = require('node:fs'), path = require('node:path');
const {WriteQueue} = require('./write-queue.cjs');

class PickupSettings {
  constructor(file, options = {}) {
    this.file = file;
    this.backend = options.backend || 'json';
    this.pool = this.backend === 'postgres' ? (options.pool || require('./database.cjs').createPool(process.env.DATABASE_URL)) : null;
    this.value = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { paused: false, revision: 0 };
    this.writes = new WriteQueue('Pickup settings');
    this.readyPromise = null;
  }
  ready() {
    if (this.backend !== 'postgres') return Promise.resolve(this);
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        try {
          const { rows } = await this.pool.query('SELECT paused, revision FROM fifth_pickup_settings WHERE id = true');
          if (rows.length) this.value = { paused: rows[0].paused, revision: rows[0].revision };
        } catch (error) {
          console.error('Pickup settings load failed: ' + error.message);
        }
        return this;
      })();
    }
    return this.readyPromise;
  }
  get() { return { ...this.value }; }
  update(input) {
    if (typeof input.paused !== 'boolean') throw Error('Paused must be true or false.');
    if (input.revision !== this.value.revision) { const e = Error('Pickup settings changed. Review the latest status.'); e.status = 409; throw e; }
    const next = { paused: input.paused, revision: this.value.revision + 1, updatedAt: Date.now() };
    if (this.backend === 'postgres') {
      this.writes.push(() => this.pool.query('INSERT INTO fifth_pickup_settings (id, paused, revision) VALUES (true, $1, $2) ON CONFLICT (id) DO UPDATE SET paused = $1, revision = $2', [input.paused, next.revision]));
      this.value = next;
      return this.get();
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(next, null, 2));
    fs.renameSync(this.file + '.tmp', this.file);
    this.value = next;
    return this.get();
  }
  flush() {
    return this.backend === 'postgres' ? this.writes.flush() : Promise.resolve();
  }
}
module.exports = { PickupSettings };
