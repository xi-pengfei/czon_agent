-- czon_agent 2.0 · 001 初始结构
-- 范围：身份与组织、登录会话、组织同步、任务与任务事件、对话、审计（设计见 docs/v2/design-01 第 5、6 节）
-- 约定：主键 UUID；时间 timestamptz；停用、离职一律标记不活跃，不物理删除。

-- ---------- 身份与组织 ----------

CREATE TABLE org_sources (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type               text NOT NULL,                 -- manual / api_push / dingtalk / ldap / ...（适配器类型，可扩展）
  name               text NOT NULL,
  config_ciphertext  text,                          -- 适配器配置，应用层加密后保存
  enabled            boolean NOT NULL DEFAULT true,
  sync_cron          text,
  last_full_sync_at  timestamptz,
  last_sync_status   text,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE departments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id    uuid NOT NULL REFERENCES org_sources(id),
  external_id  text NOT NULL,
  parent_id    uuid REFERENCES departments(id),
  name         text NOT NULL,
  sort_order   integer NOT NULL DEFAULT 0,
  path         text NOT NULL DEFAULT '',            -- 物化路径，便于查“含下级”
  active       boolean NOT NULL DEFAULT true,
  synced_at    timestamptz,
  UNIQUE (source_id, external_id)
);
CREATE INDEX departments_parent_idx ON departments (parent_id);
CREATE INDEX departments_path_idx ON departments (path text_pattern_ops);

CREATE TABLE people (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id          uuid NOT NULL REFERENCES org_sources(id),
  external_id        text NOT NULL,
  name               text NOT NULL,
  employee_no        text,
  mobile_ciphertext  text,                          -- 手机号加密保存
  mobile_hash        text,                          -- 带密钥的哈希（HMAC），用于关联查找
  email              text,
  title              text,
  active             boolean NOT NULL DEFAULT true,
  synced_at          timestamptz,
  raw                jsonb NOT NULL DEFAULT '{}'::jsonb,  -- 只存白名单字段
  UNIQUE (source_id, external_id)
);
CREATE INDEX people_mobile_hash_idx ON people (mobile_hash) WHERE mobile_hash IS NOT NULL;
CREATE INDEX people_employee_no_idx ON people (employee_no) WHERE employee_no IS NOT NULL;

CREATE TABLE person_departments (
  person_id      uuid NOT NULL REFERENCES people(id),
  department_id  uuid NOT NULL REFERENCES departments(id),
  is_primary     boolean NOT NULL DEFAULT false,
  is_leader      boolean NOT NULL DEFAULT false,
  title          text,
  PRIMARY KEY (person_id, department_id)
);
CREATE INDEX person_departments_department_idx ON person_departments (department_id);

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id        uuid UNIQUE REFERENCES people(id),  -- 本地管理员可以不对应人员
  username         text UNIQUE,                        -- 本地登录名
  display_name     text NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  is_system_admin  boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_login_at    timestamptz
);

CREATE TABLE user_identities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id),
  provider         text NOT NULL,                      -- local / dingtalk / oidc / ...
  provider_tenant  text NOT NULL DEFAULT '',           -- 钉钉 corpId、OIDC issuer 等
  subject          text NOT NULL,                      -- 该登录方式里的唯一用户 ID
  password_hash    text,                               -- 仅 local
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_tenant, subject)
);
CREATE INDEX user_identities_user_idx ON user_identities (user_id);

CREATE TABLE login_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  token_hash    text NOT NULL UNIQUE,                  -- 只存令牌的哈希
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  ip            text,
  user_agent    text
);
CREATE INDEX login_sessions_user_idx ON login_sessions (user_id);

CREATE TABLE sync_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id    uuid NOT NULL REFERENCES org_sources(id),
  kind         text NOT NULL CHECK (kind IN ('full', 'incremental', 'push')),
  status       text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  stats        jsonb NOT NULL DEFAULT '{}'::jsonb,     -- 新增 / 更新 / 停用数量
  error        text
);
CREATE INDEX sync_jobs_source_idx ON sync_jobs (source_id, started_at DESC);

-- ---------- 对话（沿用 1.x 结构，owner 改为 user_id） ----------

CREATE TABLE chat_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  title       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_sessions_user_updated_idx ON chat_sessions (user_id, updated_at DESC);

CREATE TABLE chat_messages (
  id             bigserial PRIMARY KEY,
  session_id     uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role           text NOT NULL CHECK (role IN ('user', 'assistant')),
  content        text NOT NULL,
  duration_ms    integer,
  input_tokens   integer,
  output_tokens  integer,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_session_idx ON chat_messages (session_id, id);

CREATE TABLE chat_artifacts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  message_id    bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  name          text NOT NULL,
  source_path   text NOT NULL,
  storage_name  text NOT NULL,
  mime          text NOT NULL,
  size          bigint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_artifacts_session_message_idx ON chat_artifacts (session_id, message_id);

-- ---------- 任务与任务事件 ----------

CREATE TABLE runs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id),
  session_id         uuid REFERENCES chat_sessions(id),
  status             text NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'stopped', 'interrupted', 'rejected')),
  fingerprint        text,                             -- 请求指纹，同一请求只生成一条
  model              text,
  skills             text[] NOT NULL DEFAULT '{}',
  lease_owner        text,
  lease_expires_at   timestamptz,
  stop_requested_at  timestamptz,
  input_tokens       integer NOT NULL DEFAULT 0,
  output_tokens      integer NOT NULL DEFAULT 0,
  error              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  started_at         timestamptz,
  finished_at        timestamptz
);
CREATE UNIQUE INDEX runs_user_fingerprint_idx ON runs (user_id, fingerprint) WHERE fingerprint IS NOT NULL;
CREATE INDEX runs_queue_idx ON runs (created_at) WHERE status = 'queued';
CREATE INDEX runs_lease_idx ON runs (lease_expires_at) WHERE status = 'running';
CREATE INDEX runs_user_idx ON runs (user_id, created_at DESC);

CREATE TABLE run_events (
  seq         bigserial PRIMARY KEY,
  run_id      uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id),
  type        text NOT NULL,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX run_events_run_idx ON run_events (run_id, seq);

-- ---------- 审计 ----------

CREATE TABLE audit_log (
  id             bigserial PRIMARY KEY,
  actor_user_id  uuid REFERENCES users(id),            -- 系统动作可以为空
  action         text NOT NULL,
  target_type    text,
  target_id      text,
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip             text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);
CREATE INDEX audit_log_actor_idx ON audit_log (actor_user_id, created_at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id);
