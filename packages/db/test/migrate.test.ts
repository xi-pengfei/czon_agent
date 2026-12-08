import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMigrations, migrate } from '../src/migrate.ts';
import { freshDatabase } from './helpers.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function db() {
  const d = await freshDatabase();
  cleanups.push(d.drop);
  return d.pool;
}

async function tempDir(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'czon-mig-'));
  for (const [name, sql] of Object.entries(files)) await writeFile(join(dir, name), sql);
  return dir;
}

describe('migrate', () => {
  it('空库一键迁移成功，所有表都建好', async () => {
    const pool = await db();
    const result = await migrate(pool);
    expect(result.applied).toEqual(['001_init.sql']);

    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual([
      'audit_log',
      'chat_artifacts',
      'chat_messages',
      'chat_sessions',
      'departments',
      'login_sessions',
      'org_sources',
      'people',
      'person_departments',
      'run_events',
      'runs',
      'schema_migrations',
      'sync_jobs',
      'user_identities',
      'users',
    ]);
  });

  it('重复执行不会重复迁移', async () => {
    const pool = await db();
    await migrate(pool);
    const again = await migrate(pool);
    expect(again).toEqual({ applied: [], skipped: ['001_init.sql'] });
  });

  it('多个进程同时启动迁移，只执行一次', async () => {
    const pool = await db();
    const results = await Promise.all([migrate(pool), migrate(pool), migrate(pool)]);
    expect(results.flatMap((r) => r.applied)).toEqual(['001_init.sql']);
    const { rows } = await pool.query('SELECT version FROM schema_migrations');
    expect(rows).toHaveLength(1);
  });

  it('已执行的迁移被修改后报错', async () => {
    const pool = await db();
    const dir = await tempDir({ '001_a.sql': 'CREATE TABLE a (id int);' });
    await migrate(pool, dir);
    await writeFile(join(dir, '001_a.sql'), 'CREATE TABLE a (id bigint);');
    await expect(migrate(pool, dir)).rejects.toThrow(/被修改过/);
  });

  it('失败的迁移整体回滚、不记录，后面的不执行', async () => {
    const pool = await db();
    const dir = await tempDir({
      '001_ok.sql': 'CREATE TABLE ok (id int);',
      '002_bad.sql': 'CREATE TABLE half (id int); SELECT * FROM no_such_table;',
      '003_next.sql': 'CREATE TABLE next (id int);',
    });
    await expect(migrate(pool, dir)).rejects.toThrow(/002_bad\.sql 执行失败/);
    const { rows } = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
    expect(rows.map((r) => r.version)).toEqual(['001']);
    const half = await pool.query(`SELECT to_regclass('public.half') AS t`);
    expect(half.rows[0].t).toBeNull();
    const next = await pool.query(`SELECT to_regclass('public.next') AS t`);
    expect(next.rows[0].t).toBeNull();
  });

  it('数据库里有代码中不存在的迁移时报错', async () => {
    const pool = await db();
    const dir = await tempDir({ '001_a.sql': 'SELECT 1;', '002_b.sql': 'SELECT 1;' });
    await migrate(pool, dir);
    const older = await tempDir({ '001_a.sql': 'SELECT 1;' });
    await expect(migrate(pool, older)).rejects.toThrow(/代码中不存在的迁移：002/);
  });

  it('文件名不规范或编号重复时报错', async () => {
    await expect(loadMigrations(await tempDir({ 'init.sql': '' }))).rejects.toThrow(/不符合规范/);
    await expect(loadMigrations(await tempDir({ '001_a.sql': '', '001_b.sql': '' }))).rejects.toThrow(/编号重复/);
  });
});
