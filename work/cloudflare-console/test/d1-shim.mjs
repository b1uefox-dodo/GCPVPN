import { DatabaseSync } from 'node:sqlite';

class D1Prepared {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new D1Prepared(this.sqlite, this.sql, params);
  }

  _stmt() {
    return this.sqlite.prepare(this.sql);
  }

  async first(colName) {
    const row = this._stmt().get(...this.params);
    if (!row) return null;
    const obj = { ...row };
    if (colName !== undefined) return obj[colName] ?? null;
    return obj;
  }

  async all() {
    const rows = this._stmt().all(...this.params).map((r) => ({ ...r }));
    return { success: true, results: rows, meta: {} };
  }

  async run() {
    const info = this._stmt().run(...this.params);
    return {
      success: true,
      meta: {
        changes: Number(info?.changes ?? 0),
        last_row_id: Number(info?.lastInsertRowid ?? 0),
      },
    };
  }
}

export class D1Shim {
  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
  }

  async exec(sql) {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }

  prepare(sql) {
    return new D1Prepared(this.sqlite, sql);
  }

  async batch(stmts) {
    const out = [];
    this.sqlite.exec('BEGIN');
    try {
      for (const s of stmts) {
        const trimmed = s.sql.trim().toUpperCase();
        if (trimmed.startsWith('SELECT') || trimmed.startsWith('PRAGMA')) {
          out.push(await s.all());
        } else {
          out.push(await s.run());
        }
      }
      this.sqlite.exec('COMMIT');
      return out;
    } catch (err) {
      try {
        this.sqlite.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }
}
