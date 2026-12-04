const fs = require('node:fs');
const path = require('node:path');
const {WriteQueue} = require('./write-queue.cjs');
const catalog = require('./menu-data.json');

class MenuStore {
  constructor(file, options = {}) {
    this.file = file;
    this.backend = options.backend || 'json';
    this.pool = this.backend === 'postgres' ? (options.pool || require('./database.cjs').createPool(process.env.DATABASE_URL)) : null;
    this.overrides = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    this.writes = new WriteQueue('Menu availability');
    this.readyPromise = null;
  }
  ready() {
    if (this.backend !== 'postgres') return Promise.resolve(this);
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        try {
          const { rows } = await this.pool.query('SELECT id, available, revision FROM fifth_menu_items');
          if (rows.length) {
            const overrides = {};
            for (const row of rows) overrides[row.id] = { available: row.available, revision: row.revision };
            this.overrides = { ...this.overrides, ...overrides };
          }
        } catch (error) {
          console.error('Menu availability load failed: ' + error.message);
        }
        return this;
      })();
    }
    return this.readyPromise;
  }
  list() {
    return catalog.map(item => ({ ...item, available: this.overrides[item.id]?.available ?? item.available, revision: this.overrides[item.id]?.revision || 0 }));
  }
  update(id, input) {
    if (!catalog.some(item => item.id === id)) { const e = new Error('Menu item not found.'); e.status = 404; throw e; }
    if (typeof input.available !== 'boolean') throw new Error('Availability must be true or false.');
    const current = this.overrides[id] || { revision: 0 };
    if (input.revision !== current.revision) { const e = new Error('Availability changed in another tab. Review the latest menu.'); e.status = 409; throw e; }
    const next = { ...this.overrides, [id]: { available: input.available, revision: current.revision + 1, updatedAt: Date.now() } };
    if (this.backend === 'postgres') {
      const item = catalog.find(item => item.id === id);
      const revision = current.revision + 1;
      this.writes.push(() => this.pool.query('INSERT INTO fifth_menu_items (id, name, price, available, revision) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET available = $4, revision = $5', [id, item.name, item.price, input.available, revision]));
      this.overrides = next;
      return this.list().find(item => item.id === id);
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(next, null, 2));
    fs.renameSync(this.file + '.tmp', this.file);
    this.overrides = next;
    return this.list().find(item => item.id === id);
  }
  flush() {
    return this.backend === 'postgres' ? this.writes.flush() : Promise.resolve();
  }
}
module.exports = { MenuStore };
