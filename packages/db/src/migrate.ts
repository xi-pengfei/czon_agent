import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Pool } from 'pg';

/** 迁移文件名：三位以上编号 + 下划线 + 名称，例如 001_init.sql */
const FILE_PATTERN = /^(\d{3,})_([a-z0-9_]+)\.sql$/;

/** 同一时刻只允许一个进程执行迁移（多个 API / Worker 同时启动时） */
const LOCK_KEY = 728_401_001;

export const DEFAULT_MIGRATIONS_DIR = resolve(import.meta.dirname, '../../../db/migrations');

export interface Migration {
  version: string;
  name: string;
  file: string;
  sql: string;
  checksum: string;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export async function loadMigrations(dir: string = DEFAULT_MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const migrations: Migration[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const m = FILE_PATTERN.exec(file);
    if (!m) throw new Error(`迁移文件名不符合规范（编号_名称.sql）：${file}`);
    const version = m[1]!;
    if (seen.has(version)) throw new Error(`迁移编号重复：${version}`);
    seen.add(version);
    const sql = await readFile(join(dir, file), 'utf8');
    migrations.push({ version, name: m[2]!, file, sql, checksum: sha256(sql) });
  }
  return migrations;
}

/**
 * 按编号顺序执行还没执行过的迁移。
 * - 每个迁移在自己的事务里执行，失败则回滚、不记录，后面的迁移不再执行。
 * - 已执行过的迁移如果文件内容被改了，直接报错，不静默跳过。
 */
export async function migrate(pool: Pool, dir: string = DEFAULT_MIGRATIONS_DIR): Promise<MigrateResult> {
  const migrations = await loadMigrations(dir);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version     text PRIMARY KEY,
          name        text NOT NULL,
          checksum    text NOT NULL,
          applied_at  timestamptz NOT NULL DEFAULT now()
        )`);
      const { rows } = await client.query<{ version: string; checksum: string }>(
        'SELECT version, checksum FROM schema_migrations',
      );
      const done = new Map(rows.map((r) => [r.version, r.checksum]));

      const known = new Set(migrations.map((m) => m.version));
      const unknown = [...done.keys()].filter((v) => !known.has(v));
      if (unknown.length > 0) {
        throw new Error(`数据库里有代码中不存在的迁移：${unknown.join(', ')}（代码版本可能比数据库旧）`);
      }

      const result: MigrateResult = { applied: [], skipped: [] };
      for (const m of migrations) {
        const prev = done.get(m.version);
        if (prev !== undefined) {
          if (prev !== m.checksum) {
            throw new Error(`迁移 ${m.file} 在执行后被修改过；已执行的迁移不能改，请新增一个迁移`);
          }
          result.skipped.push(m.file);
          continue;
        }
        await client.query('BEGIN');
        try {
          await client.query(m.sql);
          await client.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
            m.version,
            m.name,
            m.checksum,
          ]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw new Error(`迁移 ${m.file} 执行失败：${(err as Error).message}`, { cause: err });
        }
        result.applied.push(m.file);
      }
      return result;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
