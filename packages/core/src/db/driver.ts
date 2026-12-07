import type { Database as BunDatabase } from 'bun:sqlite';

export type SqlValue = string | number | boolean | null | undefined | Uint8Array;
export type SqlParam = SqlValue;

export interface SqlRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

export interface SqlDriver {
  exec(sql: string): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | null>;
  run(sql: string, params?: SqlParam[]): Promise<SqlRunResult>;
}

export function normalizeParams(
  params: SqlParam[] = [],
): Array<string | number | null | Uint8Array> {
  return params.map((param) => {
    if (param === undefined) return null;
    if (typeof param === 'boolean') return param ? 1 : 0;
    return param;
  });
}

type BunSqliteModule = typeof import('bun:sqlite');

function loadBunSqlite(): BunSqliteModule {
  const meta = import.meta as unknown as { require?: (id: string) => unknown };
  const req = meta.require;
  if (typeof req !== 'function') {
    throw new Error('bun:sqlite is only available when running under Bun');
  }
  return req('bun:sqlite') as BunSqliteModule;
}

export class BunSqliteDriver implements SqlDriver {
  private readonly db: BunDatabase;

  constructor(path = ':memory:') {
    const { Database } = loadBunSqlite();
    this.db = new Database(path, { create: true });
    try {
      this.db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      // In-memory databases do not support WAL; ignore.
    }
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const statement = this.db.prepare(sql);
    const rows = statement.all(...normalizeParams(params));
    return rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: SqlParam[] = [],
  ): Promise<T | null> {
    const statement = this.db.prepare(sql);
    const row = statement.get(...normalizeParams(params));
    return (row as T | undefined) ?? null;
  }

  async run(sql: string, params: SqlParam[] = []): Promise<SqlRunResult> {
    const statement = this.db.prepare(sql);
    const result = statement.run(...normalizeParams(params));
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
  }

  close(): void {
    this.db.close();
  }

  getRawDb(): BunDatabase {
    return this.db;
  }
}

export class D1SqlDriver implements SqlDriver {
  constructor(private readonly d1: D1Database) {}

  async exec(sql: string): Promise<void> {
    await this.d1.prepare(sql).run();
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const statement = this.d1.prepare(sql).bind(...normalizeParams(params));
    const result = await statement.all();
    return (result.results ?? []) as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: SqlParam[] = [],
  ): Promise<T | null> {
    const statement = this.d1.prepare(sql).bind(...normalizeParams(params));
    const row = await statement.first<T>();
    return (row as T | null) ?? null;
  }

  async run(sql: string, params: SqlParam[] = []): Promise<SqlRunResult> {
    const statement = this.d1.prepare(sql).bind(...normalizeParams(params));
    const result = await statement.run();
    return {
      changes: result.meta?.changes ?? 0,
      lastInsertRowid: result.meta?.last_row_id,
    };
  }

  getRawDb(): D1Database {
    return this.d1;
  }
}
