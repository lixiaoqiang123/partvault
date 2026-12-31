import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export class AppDatabase {
  public readonly raw: DatabaseSync;
  private txDepth = 0;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);
    this.raw.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
    `);
  }

  public exec(sql: string): void {
    this.raw.exec(sql);
  }

  public all<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[] {
    const stmt = this.raw.prepare(sql);
    const rows = stmt.all(...params) as Record<string, unknown>[];
    return rows.map((row) => ({ ...row }) as T);
  }

  public get<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T | undefined {
    const stmt = this.raw.prepare(sql);
    const row = stmt.get(...params) as Record<string, unknown> | undefined;
    return row ? ({ ...row } as T) : undefined;
  }

  public run(sql: string, ...params: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
    const stmt = this.raw.prepare(sql);
    return stmt.run(...params);
  }

  public transaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    const spName = `sp_${this.txDepth + 1}`;
    this.txDepth += 1;
    this.raw.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${spName}`);
    try {
      const result = fn();
      this.raw.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${spName}`);
      return result;
    } catch (err) {
      try {
        this.raw.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${spName}; RELEASE SAVEPOINT ${spName}`);
      } catch {
        // Ignore nested rollback cleanup errors
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  public close(): void {
    this.raw.close();
  }
}
