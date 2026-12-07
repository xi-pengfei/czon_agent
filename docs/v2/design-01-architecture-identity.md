# czon_agent 2.0 设计文档 01：底座架构与身份组织

- 状态：草案，待确认
- 分支：`czon_agent2`
- 日期：2026-12-08
- 范围：第0层（底座）和第1层（身份与组织）。授权、连接器、知识库、Token 预算、技能和应用发布、桌面客户端、定时与自进化，后续各写一份设计。

---

## 1. 目标与原则

**目标：** 把 czon_agent 从“单机单进程的智能体”改造成“企业私有化部署、集中治理的主权智能体平台”。本文先解决两件事：

1. 底座能多进程、可扩容、执行隔离。
2. 平台知道“谁是谁、属于哪个部门”，并且这份组织信息可以来自钉钉、手工录入或外部 API。

**原则：**

- **平台自研，协议开放：** 治理能力全部自研；工具和连接器走 MCP 标准，技能走 SKILL.md 格式，computer use 复用开源驱动。
- **运行器可替换：** “执行一个任务”抽象成接口，今天是我们自己的智能体循环，将来可以换成别的运行器或在沙箱里调用子智能体。
- **服务端说了算：** 所有权限在服务端校验，不靠页面隐藏；模型提交的身份信息不当作授权依据。
- **先单机，能横向扩：** 第一版所有角色部署在一台服务器上，但进程之间只通过 PostgreSQL、Redis 和共享目录交互，以后把 Worker 挪到别的机器不用改代码。
- **不重做可能已写入外部系统的操作：** 服务重启或节点故障时，未完成的任务标记为“中断，结果待核实”，不自动重跑（保持 1.x 的做法）。
- **可审计：** 登录、组织变更、权限变更、工具调用、连接器调用都留审计记录。

---

## 2. 部署拓扑（单台服务器）

**容量假设：** 一两百名用户，高峰同时 5～10 个任务。以下规格是估算，上线前要压测确认。

- 建议起步配置：16 核 CPU、32 GB 内存、500 GB SSD，Ubuntu 22.04/24.04，Docker + Docker Compose。
- 估算依据：每个沙箱上限 1 核、2 GB；10 个并发任务约 10 核、20 GB；PostgreSQL、Redis、API、Worker 合计约 4 核、6 GB。

```
                    员工浏览器 / 手机 / 钉钉工作台
                               │ HTTPS
                    ┌──────────▼──────────┐
                    │ Nginx               │  HTTPS、静态页面、反向代理、关闭 SSE 缓冲
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │ API（FastAPI，N 个进程）│  登录、管理后台、提交任务、推送实时事件
                    └───┬──────────────┬──┘
                        │              │
              ┌─────────▼───┐    ┌─────▼──────┐
              │ PostgreSQL  │    │ Redis      │
              │ 业务数据     │    │ 登录临时态   │
              │ 任务队列+租约 │    │ 限流        │
              │ 事件记录     │    │ 实时事件转发  │
              └─────────▲───┘    └─────▲──────┘
                        │              │
                    ┌───┴──────────────┴──┐
                    │ Worker（1 个或多个进程）│  领取任务、运行智能体循环、调用模型和连接器
                    └──────────┬──────────┘
                               │ Docker API
               ┌───────────────┼───────────────┐
         ┌─────▼─────┐   ┌─────▼─────┐   ┌─────▼─────┐
         │ 沙箱容器 A  │   │ 沙箱容器 B  │   │ 沙箱容器 C  │   每个任务一个，执行命令和脚本
         └───────────┘   └───────────┘   └───────────┘

    共享目录 /srv/czon/data：上传附件、会话成果、技能包（API、Worker 共同挂载）
```

**部署方式：** 一个 `deploy/compose.yaml` 启动 nginx、api、worker、postgres、redis 五个服务；沙箱容器由 Worker 按需创建，不写在 compose 里。所有服务用同一个应用镜像，按启动命令区分角色（`python main.py api` / `python main.py worker`）。沙箱用单独的镜像 `czon-sandbox`。

**和 1.x 的区别：** 1.x 是一个进程包办一切（`.runs.lock` 文件锁防止多开，线程池执行）。2.0 拆成 API 和 Worker，靠数据库租约协调，可以开多个。

---

## 3. 任务执行

### 3.1 生命周期

```
提交 ──► queued ──► running ──► succeeded / failed / stopped
            │           │
            │           └──► interrupted（Worker 失联、租约过期，结果待核实）
            └──► rejected（超出排队上限）
```

1. **提交：** API 校验权限和额度，在 `runs` 表插入一条 `queued` 记录。用请求指纹做幂等，同一请求重复提交只生成一条（沿用 1.x 的指纹思路）。
2. **领取：** Worker 用 `SELECT … FOR UPDATE SKIP LOCKED` 领取下一条可执行任务，同时写入 `lease_owner`（Worker 标识）和 `lease_expires_at`（默认 60 秒）。领取时检查并发限制：全局上限、每用户上限、同会话串行。
3. **执行：** Worker 每 10 秒续一次租约。运行智能体循环，过程事件写入 `run_events` 表并发布到 Redis。
4. **结束：** 写最终状态、回答、Token 用量；销毁沙箱。
5. **失联处理：** 定时检查租约过期的 `running` 任务，标记为 `interrupted`，提示“结果待核实，请勿重复执行业务”。**不自动重跑。**

### 3.2 智能体循环放在哪里

**智能体循环在 Worker 里运行，只有“执行命令、读写文件”下沉到沙箱。** 这样模型密钥、连接器凭据、数据库连接都只在 Worker 里，沙箱里什么都拿不到。

| 工具 | 在哪里执行 | 说明 |
|---|---|---|
| 调用大模型 | Worker | 模型密钥只在 Worker 内存中 |
| `bash`、技能脚本 | 沙箱 | `docker exec` 执行，输出流式传回 |
| `read` / `write` | 沙箱 | 只能访问沙箱内挂载的目录 |
| `activate_skill` | Worker | 读取已授权技能的说明 |
| 连接器、MCP 工具（第3层） | Worker | 由 Worker 带上凭据调用，按用户权限校验并审计 |
| 知识库检索（第3层） | Worker | 按用户权限过滤 |
| 本地电脑操作（第5层） | 用户的桌面客户端 | Worker 把工具调用转发给该用户的客户端 |

### 3.3 可替换运行器

定义一个运行器接口，Worker 只依赖这个接口：

```python
class Runner(Protocol):
    def run(self, task: RunContext, tools: ToolGateway, events: EventSink, stop: StopSignal) -> RunResult: ...
```

- `RunContext`：用户身份、会话历史、附件、选中的模型和技能。
- `ToolGateway`：统一的工具调用入口。所有工具调用都经过它，在这里做权限校验、确认、审计，再分发到沙箱、连接器或客户端。
- 第一版只有一个实现 `NativeRunner`，即 1.x 的 `core/agent.py` 改造而来。

### 3.4 实时事件与停止

- **事件：** Worker 把事件写进 PostgreSQL 的 `run_events`（自增序号 `seq`），同时发布到 Redis 频道 `run:{run_id}` 和 `user:{user_id}`。
- **推送：** 浏览器连 API 的 SSE。API 先订阅 Redis，再从 PostgreSQL 补读 `Last-Event-ID` 之后的事件，按 `seq` 去重后推送。这样哪个 API 进程接的连接都能拿到完整事件，断线重连也能补齐（沿用 1.x 的事件回放接口）。
- **停止：** API 在 `runs` 上写 `stop_requested_at`，并发布到 Redis 频道 `ctl:{run_id}`。Worker 收到后中止智能体循环、终止沙箱里正在执行的命令。Worker 每次续租约时也会检查这个字段，防止 Redis 消息丢失。

---

## 4. 执行沙箱（Docker）

### 4.1 每个任务一个容器

| 项目 | 设置 |
|---|---|
| 镜像 | `czon-sandbox`：Python 3.12 + Office 处理库（openpyxl、python-docx、pypdf、python-pptx、reportlab）+ 常用数据处理库。由管理员维护，不允许任务自行安装依赖到镜像 |
| 用户 | 非 root（UID 1000） |
| 挂载 | `/workspace`：本会话工作目录（读写）；`/skills`：本用户被授权的技能（只读）；`/inputs`：本次任务的上传附件（只读） |
| 看不到 | 项目代码、数据库、密钥文件、`.env`、其他用户和其他会话的文件、Docker socket |
| 环境变量 | 干净环境，只有 `HOME`、`PATH`、`LANG` 等基础变量 |
| 网络 | 默认无网络（`--network none`） |
| 资源 | `--cpus 1`、`--memory 2g`、`--pids-limit 256`；工作目录配额（默认 2 GB）；单条命令超时沿用现有配置 |
| 加固 | 根文件系统只读、`/tmp` 用 tmpfs、`--cap-drop ALL`、`--security-opt no-new-privileges` |
| 生命周期 | 任务开始时创建，结束时销毁；会话文件留在共享目录，下次任务重新挂载 |

**启动延迟：** 创建容器通常在一秒左右。第一版不做预热池，实测后再决定。

### 4.2 现有技能怎么办（过渡期）

1.x 的部分技能（比如金蝶查询）直接在脚本里读 `.env` 的凭据、访问业务系统。2.0 的长期方向是改成“连接器”（第3层），凭据留在 Worker。过渡期允许技能在 `SKILL.md` 里声明需要什么：

```yaml
requires:
  secrets: [KINGDEE_APP_ID, KINGDEE_APP_SECRET]   # 只注入这几个
  network: [api.kingdee.com:443]                  # 只放行这些地址
```

- 管理员在后台审核通过后才生效。
- 运行这个技能时，Worker 只把声明的凭据注入沙箱，网络通过一个出站代理只放行声明的地址。
- 后台把这类技能标成“直连技能”，提醒尽快迁移到连接器。

### 4.3 Worker 的权限

Worker 要操作 Docker，相当于拥有宿主机的高权限。这是整个系统里最敏感的组件：

- Worker 只跑我们自己的代码，不执行任何用户或模型提供的代码（那些都在沙箱里）。
- Worker 创建容器的参数固定在代码里，不接受任务传入挂载路径或 Docker 参数（hollysys 的同一原则）。
- 后续如需更强隔离，可以改用 rootless Docker 或 gVisor 运行时，接口不变。

---

## 5. 数据层（PostgreSQL）

### 5.1 技术选择

- PostgreSQL 17，驱动 psycopg 3 + 连接池。
- 迁移：仓库里的编号 SQL 文件（`db/migrations/001_init.sql`…）+ 一个小的迁移执行器，启动前执行。不引入 ORM，保持和 1.x 一样直接写 SQL。
- 时间统一用 `timestamptz`，主键用 UUID（便于多来源合并和以后拆库）。
- 敏感数据（模型密钥、钉钉应用密钥、连接器凭据）沿用 1.x 的应用层加密：主密钥文件在数据库外，单独备份。以后可以换成 KMS。

### 5.2 配置放在哪里

| 类型 | 位置 | 例子 |
|---|---|---|
| 机器和运行配置 | `config.yaml` 或环境变量 | 数据库地址、Redis 地址、主密钥文件路径、并发上限、沙箱资源上限 |
| 业务配置 | 数据库，后台页面管理 | 模型、组织来源、钉钉应用参数、角色、技能开关 |
| 密钥 | 数据库中加密保存 | 模型 API Key、钉钉 AppSecret |

### 5.3 本文涉及的表（第0、1层）

**运行：**

- `runs`：任务。`id, user_id, session_id, status, fingerprint, model, skills, lease_owner, lease_expires_at, stop_requested_at, input_tokens, output_tokens, error, created_at, started_at, finished_at`
- `run_events`：任务事件。`seq bigserial, run_id, user_id, type, data jsonb, created_at`
- `chat_sessions`、`chat_messages`、`chat_artifacts`：沿用 1.x 结构，`owner` 改为 `user_id`

**身份与组织：** 见第 6 节。

**审计：** `audit_log`：`id, actor_user_id, action, target_type, target_id, detail jsonb, ip, created_at`

### 5.4 从 1.x 迁移数据

提供一次性导入命令 `python main.py import-v1 --sqlite data/czon_agent.db --key data/czon_agent.key`：

- 导入用户、部门、角色、模型（密钥用原主密钥解密后重新加密）、技能开关、会话、消息、成果文件。
- 1.x 的部门和用户归到“手工录入”这个组织来源下。
- 导入前后对比记录数，输出报告；只读打开 1.x 数据库，不修改原文件。

---

## 6. 身份与组织

### 6.1 三个概念分开

| 概念 | 含义 | 例子 |
|---|---|---|
| **人员**（person） | 组织里的一个人，来自某个组织来源 | 钉钉通讯录里的张三 |
| **账号**（user） | 能登录平台的主体，挂权限、额度、会话 | 张三的平台账号 |
| **登录身份**（identity） | 账号的某种登录方式 | 张三的钉钉身份、本地密码 |

- 一个账号对应一个人员（系统管理员这类本地账号可以不对应人员）。
- 一个账号可以有多个登录身份：钉钉登录、本地密码，将来再加企业微信、飞书、OA。
- **登录和组织同步是两件事：** 可以用钉钉登录，组织却从 HR 系统的 API 同步，只要用工号或手机号对上同一个人。

### 6.2 组织来源

`org_sources` 表定义组织从哪里来，可以同时存在多个：

| 类型 | 说明 | 第一版 |
|---|---|---|
| `manual` | 后台手工录入（1.x 现在的方式） | 有 |
| `dingtalk` | 钉钉通讯录同步 | 有 |
| `api_push` | 外部系统调用我们的接口推送部门和人员 | 有 |
| `api_pull` | 我们定时调外部系统接口拉取，配置字段映射 | 后续 |
| `wecom` / `feishu` / `oa` | 企业微信、飞书、内部 OA | 后续，结构相同 |

**规则：**

- 每个部门、每个人员只属于一个来源（`source_id`），并记录在来源里的原始 ID（`external_id`）。
- **同步来的数据在后台只读**，防止手工改了被下次同步覆盖。要改就去源头（比如钉钉）改。
- 平台自己的数据（角色、额度、技能授权、备注）不属于任何来源，随时可以改，同步不会动它们。
- 实际使用时一般**一家企业只启用一个主组织来源**（比如钉钉），手工来源用来补充外包、临时人员等不在钉钉里的人。

### 6.3 表结构

```
org_sources       id, type, name, config(加密 jsonb), enabled, sync_cron,
                  last_full_sync_at, last_sync_status, created_at

departments       id, source_id, external_id, parent_id, name, sort_order,
                  path(物化路径，便于查“含下级”), active, synced_at
                  唯一约束 (source_id, external_id)

people            id, source_id, external_id, name, employee_no, mobile, email,
                  title, active, synced_at, raw(jsonb, 只存白名单字段)
                  唯一约束 (source_id, external_id)

person_departments  person_id, department_id, is_primary, is_leader, title
                    （一个人可以属于多个部门）

users             id, person_id(可空), username(本地登录名，可空), display_name,
                  status(active/disabled), is_system_admin, created_at, last_login_at

user_identities   id, user_id, provider(local/dingtalk/...), provider_tenant(钉钉 corpId),
                  subject(钉钉 unionId 或 userId), password_hash(仅 local), created_at
                  唯一约束 (provider, provider_tenant, subject)

login_sessions    沿用 1.x，改存 user_id；放 PostgreSQL，活跃时间缓存到 Redis

sync_jobs         id, source_id, kind(full/incremental/push), status, started_at,
                  finished_at, stats(jsonb：新增/更新/停用数量), error
```

- 部门停用、人员离职一律**标记为不活跃，不物理删除**，保证历史会话、审计、额度记录还能对上人。
- `raw` 只保存需要的字段，不存身份证、银行卡等敏感信息（hollysys 的同一原则）。

### 6.4 账号如何与人员对上

SSO 登录时：

1. 按 `(provider, tenant, subject)` 找登录身份 → 找到就登录对应账号。
2. 找不到：在同一来源的人员里按 `external_id` 找（钉钉登录对钉钉通讯录）→ 找到就**自动开户**并绑定。
3. 还找不到：按管理员配置的**关联字段**（工号或手机号）跨来源匹配 → 找到就自动开户。
4. 都找不到：拒绝登录，提示“你不在组织名单中，请联系管理员”。

- 自动开户的账号默认拿“普通员工”角色（第2层再细化按部门自动分配角色）。
- **本地管理员账号永远可以用密码登录**，作为钉钉故障时的应急入口。

### 6.5 离职与停用

人员在来源中被停用或删除时：

- 对应账号自动停用，已登录的会话立即失效。
- 正在运行的任务：默认继续跑完但结果仅管理员可见；可配置为立即停止。（需要你确认，见第 10 节）
- 会话和成果保留，管理员可查看或转交。

---

## 7. 钉钉接入

> 下面的接口名称来自钉钉开放平台的公开资料和开发者文章。开发时以钉钉官方文档为准，逐个实测后再定稿。

### 7.1 钉钉侧准备

- 在钉钉开放平台创建“企业内部应用”，拿到 `AppKey`、`AppSecret`、`CorpId`。
- 申请权限：通讯录部门信息读权限、成员信息读权限。手机号、邮箱属于敏感字段，只在需要用手机号做关联时申请。
- 配置登录回调地址：`https://<平台域名>/api/auth/dingtalk/callback`。
- 如果钉钉要求服务器出口 IP 白名单，填平台服务器的公网出口 IP。

### 7.2 三种登录入口

| 入口 | 场景 | 流程 |
|---|---|---|
| 网页扫码 / 账号登录 | 电脑浏览器打开平台 | 跳转钉钉授权页 → 回调拿到临时授权码 → 换用户访问令牌 → 取用户 unionId → 用企业令牌把 unionId 换成企业内 userId → 按 6.4 匹配账号 |
| 钉钉工作台免登 | 在钉钉里点开平台（手机和电脑） | 页面用钉钉 JSAPI 取免登授权码 → 后端用授权码换 userId → 按 6.4 匹配账号，无需再登录 |
| 本地密码 | 管理员、应急 | 沿用 1.x |

- 登录过程中的 `state` 参数存在 Redis（5 分钟过期），防 CSRF。
- 手机端（React Native）走钉钉授权后拿到平台的会话令牌，沿用 1.x 的移动端会话机制。

### 7.3 组织同步

- **全量同步：** 从根部门开始递归读取子部门，再按部门分页读取成员，写入 `departments`、`people`、`person_departments`。全量同步结束后，这一来源里本次没出现的部门和人员标记为不活跃。
- **增量同步：** 订阅钉钉通讯录事件（成员加入、变更、离职，部门新建、修改、删除）。优先用钉钉的 **Stream 模式**：由我们的服务主动连钉钉，不需要公网回调地址，适合私有化部署。收到事件后按 ID 重新拉取该部门或人员的最新数据再写库，不直接信任事件内容。
- **兜底：** 每晚一次全量对账，弥补丢失的事件。
- **触发方式：** 后台“立即同步”按钮、定时、事件三种。每次同步记一条 `sync_jobs`，后台可以看新增、更新、停用数量和失败原因。
- **限流：** 遵守钉钉接口频率限制，失败指数退避重试。

### 7.4 关联字段

钉钉成员信息里有 `userid`（企业内唯一）、`unionid`、工号（`job_number`）、手机号等。默认：

- 钉钉登录对钉钉通讯录：直接用 `userid` 对 `external_id`。
- 跨来源（比如钉钉登录、HR 系统提供组织）：用工号关联；工号为空的企业可改用手机号。

---

## 8. 外部 API 推送组织（api_push）

给没有钉钉、或者组织以 HR 系统为准的企业用。管理员在后台创建一个 `api_push` 来源，系统生成一个专用推送令牌。外部系统调用：

```
PUT  /api/v2/org-sources/{source_id}/departments   批量写入部门（按 external_id 新增或更新）
PUT  /api/v2/org-sources/{source_id}/people        批量写入人员和所属部门
POST /api/v2/org-sources/{source_id}/full-sync     声明一次全量推送结束，没出现的记录标记为不活跃
```

- 请求头带推送令牌，令牌只能写这一个来源。
- 每次推送记 `sync_jobs` 和审计。
- 字段格式在接口文档里固定下来（部门：`external_id, parent_external_id, name, sort_order, active`；人员：`external_id, name, employee_no, mobile, email, title, active, departments[]`）。

---

## 9. 代码结构

在现有目录上扩展，不推倒重来：

```
czon_agent/
├── main.py                     # 新增子命令：api、worker、migrate、import-v1
├── core/
│   ├── agent.py                # 改造成 NativeRunner
│   ├── db/                     # 新增：连接池、迁移执行器
│   │   └── migrations/         # 001_init.sql …
│   ├── runtime/                # 新增：任务队列与租约、Worker 主循环、事件、停止
│   │   ├── queue.py
│   │   ├── worker.py
│   │   ├── events.py
│   │   ├── runner.py           # Runner 接口、ToolGateway
│   │   └── sandbox.py          # Docker 沙箱
│   ├── identity/               # 新增：账号、登录身份、组织模型、同步
│   │   ├── store.py
│   │   ├── matching.py         # 账号与人员匹配规则（6.4）
│   │   ├── sync.py             # 通用同步流程、标记不活跃
│   │   └── providers/
│   │       ├── manual.py
│   │       ├── api_push.py
│   │       └── dingtalk.py     # 登录、全量同步、Stream 增量
│   └── …                       # skills.py、llm.py、tools.py 等逐步迁移
├── adapters/server.py          # 拆分为按领域的路由文件
├── deploy/
│   ├── compose.yaml            # nginx、api、worker、postgres、redis
│   ├── nginx.conf
│   └── sandbox/Dockerfile      # czon-sandbox 镜像
└── tests/                      # 集成测试用临时 PostgreSQL 和 Redis 容器
```

---

## 10. 需要确认的问题

1. **首次钉钉登录自动开户：** 按 6.4 的规则，在钉钉通讯录里的人首次登录就自动开户、拿“普通员工”角色。可以吗？还是要求管理员先开通？（建议：自动开户）
2. **离职时正在运行的任务：** 继续跑完（结果只给管理员看），还是立即停止？（建议：立即停止，业务写入类任务更安全）
3. **关联字段：** 你们的钉钉通讯录里工号（job_number）是否都填了？如果没有，是否同意申请手机号权限用来关联？
4. **1.x 数据迁移：** 现在有没有正在使用 1.x 的客户需要迁移数据？如果没有，`import-v1` 可以往后放。
5. **服务器网络：** 服务器能否主动访问外网（钉钉接口、模型接口）？钉钉 Stream 模式需要服务器能连到钉钉。
6. **沙箱镜像预装哪些库：** 除了第 4.1 节列出的，现有技能还依赖什么？我会先扫描现有技能的依赖列一个清单给你确认。

---

## 11. 实施计划与验收

每一步都在 `czon_agent2` 上提交，带自动化测试。

| 步骤 | 内容 | 验收 |
|---|---|---|
| M1 数据层 | PostgreSQL、迁移执行器、第 5、6 节的表；本地开发用 compose 起数据库 | 空库一键迁移成功；集成测试用临时数据库通过 |
| M2 API 与 Worker 拆分 | 任务表 + 租约、Worker 主循环、事件写库 + Redis 转发、SSE、停止、失联标记 | 两个 Worker 同时运行；同一请求重复提交只执行一次；杀掉 Worker 后任务变 `interrupted`；断线重连事件不丢 |
| M3 Docker 沙箱 | `czon-sandbox` 镜像，bash/read/write 进沙箱，资源限制，过渡期技能的凭据与网络声明 | 沙箱里读不到 `.env`、数据库、其他会话文件；无网络；超内存被杀不影响其他任务；现有三个技能能正常运行 |
| M4 组织模型 | 手工来源、`api_push` 来源、后台组织页面改造（来源标识、同步数据只读） | 推送部门和人员、全量结束后标记不活跃；手工与同步数据并存 |
| M5 钉钉 | 网页登录、工作台免登、全量同步、Stream 增量、夜间对账 | 在测试钉钉企业里：扫码登录自动开户；新增、修改、离职人员在约 1 分钟内同步；离职后会话失效 |
| M6 单机部署 | compose 一键部署、Nginx HTTPS、备份与恢复脚本（数据库 + 共享目录 + 主密钥） | 新服务器按文档部署成功；从备份恢复后数据和文件一致 |

M1～M3 是底座，M4～M5 是身份。M3 完成后就可以和第2层（统一授权）并行设计。
