# @czon/db

czon_agent 2.0 的数据层：PostgreSQL 17 + `pg` + Kysely，编号 SQL 迁移。

- 迁移文件：仓库根目录 `db/migrations/`，文件名 `编号_名称.sql`。已执行的迁移不能修改，要改就新增一个。
- 执行迁移：`DATABASE_URL=postgres://... pnpm db:migrate`。多个进程同时执行时用数据库锁保证只执行一次；每个迁移在自己的事务里，失败整体回滚。
- 表的类型：`src/schema.ts`，新增迁移时同步修改。
- 测试：`pnpm --filter @czon/db test`。测试自带临时 PostgreSQL 17（embedded-postgres），不需要 Docker；也可以设置 `TEST_PG_ADMIN_URL` 使用已有的数据库。
