#!/usr/bin/env node
// 用法：DATABASE_URL=postgres://... node packages/db/src/cli.ts migrate [迁移目录]
import { createPool } from './client.ts';
import { DEFAULT_MIGRATIONS_DIR, migrate } from './migrate.ts';

const [command, dir = DEFAULT_MIGRATIONS_DIR] = process.argv.slice(2);

if (command !== 'migrate') {
  console.error('用法：cli.ts migrate [迁移目录]');
  process.exit(2);
}

const pool = createPool({ max: 1 });
try {
  const { applied, skipped } = await migrate(pool, dir);
  for (const f of applied) console.log(`已执行  ${f}`);
  console.log(`完成：新执行 ${applied.length} 个，已是最新 ${skipped.length} 个`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
