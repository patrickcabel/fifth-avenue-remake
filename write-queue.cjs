// Serialised write-behind queue for the Postgres backend.
//
// The store API is synchronous (the dashboard, the Vapi tools and the test
// suites all call it that way), so database writes are queued here instead of
// being awaited inline. Every write replaces the full table state, so a later
// successful write repairs anything an earlier failed write missed.
class WriteQueue {
  constructor(label) {
    this.label = label || 'Database';
    this.chain = Promise.resolve();
    this.pending = 0;
    this.lastError = null;
  }
  push(task) {
    this.pending += 1;
    this.chain = this.chain
      .then(task)
      .then(
        () => { this.lastError = null; },
        (error) => {
          this.lastError = error && error.message ? error.message : 'Unknown database error.';
          console.error(this.label + ' write failed: ' + this.lastError);
        }
      )
      .finally(() => { this.pending -= 1; });
    return this.chain;
  }
  async flush() {
    await this.chain;
    if (this.lastError) {
      const error = new Error(this.label + ' write failed: ' + this.lastError);
      error.status = 503;
      throw error;
    }
  }
}

module.exports = { WriteQueue };
