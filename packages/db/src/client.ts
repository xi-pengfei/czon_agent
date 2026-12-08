import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.ts';

export interface DbOptions {
  /** postgres://user:pass@host:5432/db；默认读环境变量 DATABASE_URL */
  connectionString?: string;
  /** 连接池大小，默认 10 */
  max?: number;
}

export function createPool(options: DbOptions = {}): pg.Pool {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('缺少数据库地址：请设置 DATABASE_URL');
  return new pg.Pool({ connectionString, max: options.max ?? 10 });
}

export function createDb(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
