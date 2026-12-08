import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/client.ts';
import { migrate } from '../src/migrate.ts';
import type { Database } from '../src/schema.ts';
import { freshDatabase } from './helpers.ts';

let db: Kysely<Database>;
let drop: () => Promise<void>;

beforeAll(async () => {
  const d = await freshDatabase();
  drop = d.drop;
  await migrate(d.pool);
  db = createDb(d.pool);
});

afterAll(async () => {
  await drop();
});

async function source(type = 'manual') {
  return db.insertInto('org_sources').values({ type, name: `${type} 来源` }).returningAll().executeTakeFirstOrThrow();
}

describe('身份与组织', () => {
  it('同一来源里外部 ID 唯一；不同来源可以重复', async () => {
    const a = await source('dingtalk');
    const b = await source('api_push');
    await db.insertInto('people').values({ source_id: a.id, external_id: 'u1', name: '张三' }).execute();
    await db.insertInto('people').values({ source_id: b.id, external_id: 'u1', name: '张三' }).execute();
    await expect(
      db.insertInto('people').values({ source_id: a.id, external_id: 'u1', name: '张三' }).execute(),
    ).rejects.toThrow(/people_source_id_external_id_key/);
  });

  it('登录身份按 (provider, tenant, subject) 唯一；一个账号可以有多个登录方式', async () => {
    const user = await db.insertInto('users').values({ display_name: '李四' }).returningAll().executeTakeFirstOrThrow();
    expect(user.status).toBe('active');
    expect(user.created_at).toBeInstanceOf(Date);
    await db.insertInto('user_identities').values({ user_id: user.id, provider: 'dingtalk', provider_tenant: 'corp1', subject: 'x' }).execute();
    await db.insertInto('user_identities').values({ user_id: user.id, provider: 'local', subject: 'lisi', password_hash: 'h' }).execute();
    await expect(
      db.insertInto('user_identities').values({ user_id: user.id, provider: 'dingtalk', provider_tenant: 'corp1', subject: 'x' }).execute(),
    ).rejects.toThrow(/user_identities_provider_provider_tenant_subject_key/);
  });

  it('一个人员只对应一个账号', async () => {
    const s = await source();
    const p = await db.insertInto('people').values({ source_id: s.id, external_id: 'p9', name: '王五' }).returningAll().executeTakeFirstOrThrow();
    await db.insertInto('users').values({ display_name: '王五', person_id: p.id }).execute();
    await expect(db.insertInto('users').values({ display_name: '王五2', person_id: p.id }).execute()).rejects.toThrow(/users_person_id_key/);
  });

  it('账号状态只能是 active / disabled', async () => {
    await expect(
      db.insertInto('users').values({ display_name: 'x', status: 'deleted' as never }).execute(),
    ).rejects.toThrow(/users_status_check/);
  });
});

describe('任务', () => {
  it('同一用户的同一请求指纹只能有一条任务', async () => {
    const user = await db.insertInto('users').values({ display_name: '赵六' }).returningAll().executeTakeFirstOrThrow();
    const run = await db.insertInto('runs').values({ user_id: user.id, fingerprint: 'f1', skills: ['客户应收查询'] }).returningAll().executeTakeFirstOrThrow();
    expect(run.status).toBe('queued');
    expect(run.skills).toEqual(['客户应收查询']);
    await expect(db.insertInto('runs').values({ user_id: user.id, fingerprint: 'f1' }).execute()).rejects.toThrow(/runs_user_fingerprint_idx/);
    // 没有指纹的任务不受限制
    await db.insertInto('runs').values({ user_id: user.id }).execute();
    await db.insertInto('runs').values({ user_id: user.id }).execute();
  });

  it('任务事件按序号递增，可以从某个序号之后补读', async () => {
    const user = await db.insertInto('users').values({ display_name: '钱七' }).returningAll().executeTakeFirstOrThrow();
    const run = await db.insertInto('runs').values({ user_id: user.id }).returningAll().executeTakeFirstOrThrow();
    for (const type of ['started', 'tool_call', 'finished']) {
      await db.insertInto('run_events').values({ run_id: run.id, user_id: user.id, type, data: { type } }).execute();
    }
    const all = await db.selectFrom('run_events').selectAll().where('run_id', '=', run.id).orderBy('seq').execute();
    expect(all.map((e) => e.type)).toEqual(['started', 'tool_call', 'finished']);
    const after = await db.selectFrom('run_events').select('type').where('run_id', '=', run.id).where('seq', '>', all[0]!.seq).orderBy('seq').execute();
    expect(after.map((e) => e.type)).toEqual(['tool_call', 'finished']);
  });

  it('非法任务状态被拒绝', async () => {
    const user = await db.insertInto('users').values({ display_name: 'x' }).returningAll().executeTakeFirstOrThrow();
    await expect(db.insertInto('runs').values({ user_id: user.id, status: 'done' as never }).execute()).rejects.toThrow(/runs_status_check/);
  });
});

describe('审计', () => {
  it('可以记录系统动作（没有操作人）', async () => {
    const row = await db
      .insertInto('audit_log')
      .values({ action: 'org.sync', target_type: 'org_source', target_id: 'x', detail: { added: 3 } })
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(row.actor_user_id).toBeNull();
    expect(row.detail).toEqual({ added: 3 });
  });
});
