import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';

/** 有默认值的时间列：读出来是 Date，写入时可省略 */
type CreatedAt = ColumnType<Date, Date | string | undefined, Date | string>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
/** bigserial / bigint：pg 驱动读出来是字符串，避免超出 JS 安全整数 */
type BigSerial = ColumnType<string, never, never>;
type BigInt = ColumnType<string, string | number | bigint, string | number | bigint>;
type Json = ColumnType<Record<string, unknown>, Record<string, unknown> | undefined, Record<string, unknown>>;

export interface OrgSourcesTable {
  id: Generated<string>;
  type: string;
  name: string;
  config_ciphertext: string | null;
  enabled: Generated<boolean>;
  sync_cron: string | null;
  last_full_sync_at: NullableTimestamp;
  last_sync_status: string | null;
  created_at: CreatedAt;
}

export interface DepartmentsTable {
  id: Generated<string>;
  source_id: string;
  external_id: string;
  parent_id: string | null;
  name: string;
  sort_order: Generated<number>;
  path: Generated<string>;
  active: Generated<boolean>;
  synced_at: NullableTimestamp;
}

export interface PeopleTable {
  id: Generated<string>;
  source_id: string;
  external_id: string;
  name: string;
  employee_no: string | null;
  mobile_ciphertext: string | null;
  mobile_hash: string | null;
  email: string | null;
  title: string | null;
  active: Generated<boolean>;
  synced_at: NullableTimestamp;
  raw: Json;
}

export interface PersonDepartmentsTable {
  person_id: string;
  department_id: string;
  is_primary: Generated<boolean>;
  is_leader: Generated<boolean>;
  title: string | null;
}

export type UserStatus = 'active' | 'disabled';

export interface UsersTable {
  id: Generated<string>;
  person_id: string | null;
  username: string | null;
  display_name: string;
  status: ColumnType<UserStatus, UserStatus | undefined, UserStatus>;
  is_system_admin: Generated<boolean>;
  created_at: CreatedAt;
  last_login_at: NullableTimestamp;
}

export interface UserIdentitiesTable {
  id: Generated<string>;
  user_id: string;
  provider: string;
  provider_tenant: Generated<string>;
  subject: string;
  password_hash: string | null;
  created_at: CreatedAt;
}

export interface LoginSessionsTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  created_at: CreatedAt;
  expires_at: Timestamp;
  last_seen_at: CreatedAt;
  revoked_at: NullableTimestamp;
  ip: string | null;
  user_agent: string | null;
}

export interface SyncJobsTable {
  id: Generated<string>;
  source_id: string;
  kind: 'full' | 'incremental' | 'push';
  status: 'running' | 'succeeded' | 'failed';
  started_at: CreatedAt;
  finished_at: NullableTimestamp;
  stats: Json;
  error: string | null;
}

export interface ChatSessionsTable {
  id: Generated<string>;
  user_id: string;
  title: string;
  created_at: CreatedAt;
  updated_at: CreatedAt;
}

export interface ChatMessagesTable {
  id: BigSerial;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  duration_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: CreatedAt;
}

export interface ChatArtifactsTable {
  id: Generated<string>;
  session_id: string;
  message_id: BigInt;
  name: string;
  source_path: string;
  storage_name: string;
  mime: string;
  size: BigInt;
  created_at: CreatedAt;
}

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'interrupted' | 'rejected';

export interface RunsTable {
  id: Generated<string>;
  user_id: string;
  session_id: string | null;
  status: ColumnType<RunStatus, RunStatus | undefined, RunStatus>;
  fingerprint: string | null;
  model: string | null;
  skills: ColumnType<string[], string[] | undefined, string[]>;
  lease_owner: string | null;
  lease_expires_at: NullableTimestamp;
  stop_requested_at: NullableTimestamp;
  input_tokens: Generated<number>;
  output_tokens: Generated<number>;
  error: string | null;
  created_at: CreatedAt;
  started_at: NullableTimestamp;
  finished_at: NullableTimestamp;
}

export interface RunEventsTable {
  seq: BigSerial;
  run_id: string;
  user_id: string;
  type: string;
  data: Json;
  created_at: CreatedAt;
}

export interface AuditLogTable {
  id: BigSerial;
  actor_user_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: Json;
  ip: string | null;
  created_at: CreatedAt;
}

export interface Database {
  org_sources: OrgSourcesTable;
  departments: DepartmentsTable;
  people: PeopleTable;
  person_departments: PersonDepartmentsTable;
  users: UsersTable;
  user_identities: UserIdentitiesTable;
  login_sessions: LoginSessionsTable;
  sync_jobs: SyncJobsTable;
  chat_sessions: ChatSessionsTable;
  chat_messages: ChatMessagesTable;
  chat_artifacts: ChatArtifactsTable;
  runs: RunsTable;
  run_events: RunEventsTable;
  audit_log: AuditLogTable;
}

export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type UserUpdate = Updateable<UsersTable>;
export type Person = Selectable<PeopleTable>;
export type NewPerson = Insertable<PeopleTable>;
export type Run = Selectable<RunsTable>;
export type NewRun = Insertable<RunsTable>;
