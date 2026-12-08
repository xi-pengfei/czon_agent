# czon_agent 2.0 设计文档 01：底座架构与身份组织

- 状态：草案第二版（已按 2026-12-08 的确认意见修订，见第 10 节）
- 分支：`czon_agent2`
- 日期：2026-12-08
- 技术栈：TypeScript（已确认，见 [design-00-tech-stack.md](design-00-tech-stack.md)）。Python 只用于沙箱。
- 文档索引和已确认的决定：[README.md](README.md)
- 范围：第0层（底座）和第1层（身份与组织）。授权、连接器、知识库、Token 预算、技能和应用发布、桌面客户端、定时与自进化，后续各写一份设计。

---

## 1. 目标与原则

**目标：** 把 czon_agent 从“单机单进程的智能体”改造成“企业私有化部署、集中治理的主权智能体平台”。本文先解决两件事：

1. 底座能多进程、可扩容、执行隔离。
2. 平台知道“谁是谁、属于哪个部门”，并且这份组织信息可以来自手工录入、外部系统 API、内部 OA / LDAP，或钉钉、企业微信、飞书等第三方平台。

**原则：**

- **平台自研，协议开放：** 治理能力全部自研；工具和连接器走 MCP 标准，技能走 SKILL.md 格式，computer use 复用开源驱动。
- **运行器可替换：** “执行一个任务”抽象成接口，今天是我们自己的智能体循环，将来可以换成别的运行器或在沙箱里调用子智能体。
- **服务端说了算：** 所有权限在服务端校验，不靠页面隐藏；模型提交的身份信息不当作授权依据。
- **内网优先：** 纯内网（不能访问互联网）是基本场景。模型、组织、登录都必须有不依赖互联网的做法；钉钉等互联网服务只是可选项。见第 2.1 节。
- **身份来源可扩展：** 平台核心不写任何钉钉专用逻辑。登录方式和组织来源都通过统一接口接入，钉钉只是第一个实现。见第 6.6 节。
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
                    │ API（NestJS，N 个进程） │  登录、管理后台、提交任务、推送实时事件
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

**部署方式：** 一个 `deploy/compose.yaml` 启动 nginx、api、worker、postgres、redis 五个服务；沙箱容器由 Worker 按需创建，不写在 compose 里。API 和 Worker 是同一个代码仓库里的两个应用（`apps/api`、`apps/worker`），打成同一个镜像，按启动命令区分角色。沙箱用单独的镜像 `czon-sandbox`（Python）。

**和 1.x 的区别：** 1.x 是一个进程包办一切（`.runs.lock` 文件锁防止多开，线程池执行）。2.0 拆成 API 和 Worker，靠数据库租约协调，可以开多个。

### 2.1 内网优先

平台本身不依赖任何互联网服务。按客户的网络条件分三种情况：

| 网络条件 | 模型 | 组织与登录 | 说明 |
|---|---|---|---|
| **纯内网**（无法访问互联网） | 私有化部署的模型（vLLM、Ollama、厂商一体机等 OpenAI 兼容接口，1.x 已支持） | 手工录入；内部 HR/OA 系统通过 API 推送；内部 OA 单点登录（OIDC / CAS 等）；LDAP / AD | 基本场景，必须完整可用 |
| **内网 + 受控出站**（只允许访问白名单地址） | 私有模型或白名单内的云模型 | 以上全部，加钉钉、企业微信、飞书 | 钉钉等需要把它们的接口地址加入出站白名单 |
| **可访问互联网** | 任意 | 任意 | — |

- **离线安装：** 提供离线安装包：所有 Docker 镜像（应用、沙箱、PostgreSQL、Redis、Nginx）导出为文件，前端已构建好，Node.js 和 Python 依赖都打包在镜像里。安装过程不下载任何东西。
- **不连外网的默认值：** 不调用任何外部统计、更新检查或在线字体。外部服务（钉钉、云模型、语音服务）都要管理员主动配置才会连接。
- **钉钉的 Stream 模式和外网的关系：** 钉钉是互联网上的服务，所以只要用钉钉，服务器就必须能连到钉钉。区别在于连接方向：
  - **回调模式：** 钉钉主动访问我们的服务器推送事件。服务器要有公网地址，并对互联网开放端口。
  - **Stream 模式：** 我们的服务器主动连到钉钉，建立一条长连接，钉钉通过这条连接推事件。服务器**不需要公网地址、不开放任何入站端口**，只要出站能访问钉钉的地址即可。

  所以 Stream 模式适合“内网 + 受控出站”的环境。纯内网环境根本用不了钉钉，这时组织和登录改用手工、API 推送或内部 OA。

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
| 本地电脑操作（后期） | 用户的桌面客户端 | Worker 把工具调用转发给该用户的客户端 |

### 3.3 可替换运行器

定义一个运行器接口，Worker 只依赖这个接口：

```ts
interface Runner {
  run(task: RunContext, tools: ToolGateway, events: EventSink, signal: AbortSignal): Promise<RunResult>;
}
```

- `RunContext`：用户身份、会话历史、附件、选中的模型和技能。
- `ToolGateway`：统一的工具调用入口。所有工具调用都经过它，在这里做权限校验、确认、审计，再分发到沙箱、连接器或客户端。
- 第一版只有一个实现 `NativeRunner`，用 TypeScript 重写，参考 1.x 的 `core/agent.py`，并借鉴 Claude Code、Codex、pi、DeepSeek Harness 等的设计（见 [design-04-agent-runtime.md](design-04-agent-runtime.md)）。

### 3.4 实时事件与停止

- **事件：** Worker 把事件写进 PostgreSQL 的 `run_events`（自增序号 `seq`），同时发布到 Redis 频道 `run:{run_id}` 和 `user:{user_id}`。
- **推送：** 浏览器连 API 的 SSE。API 先订阅 Redis，再从 PostgreSQL 补读 `Last-Event-ID` 之后的事件，按 `seq` 去重后推送。这样哪个 API 进程接的连接都能拿到完整事件，断线重连也能补齐（沿用 1.x 的事件回放接口）。
- **停止：** API 在 `runs` 上写 `stop_requested_at`，并发布到 Redis 频道 `ctl:{run_id}`。Worker 收到后中止智能体循环、终止沙箱里正在执行的命令。Worker 每次续租约时也会检查这个字段，防止 Redis 消息丢失。

---

## 4. 执行沙箱（Docker）

### 4.1 每个任务一个容器

| 项目 | 设置 |
|---|---|
| 镜像 | `czon-sandbox`：Python 3.12，预装库见下方清单。由平台统一维护，任务不能往镜像里安装依赖 |
| 用户 | 非 root（UID 1000） |
| 挂载 | `/workspace`：本会话工作目录（读写）；`/skills`：本用户被授权的技能（只读）；`/inputs`：本次任务的上传附件（只读） |
| 看不到 | 项目代码、数据库、密钥文件、`.env`、其他用户和其他会话的文件、Docker socket |
| 环境变量 | 干净环境，只有 `HOME`、`PATH`、`LANG` 等基础变量 |
| 网络 | 默认无网络（`--network none`） |
| 资源 | `--cpus 1`、`--memory 2g`、`--pids-limit 256`；工作目录配额（默认 2 GB）；单条命令超时沿用现有配置 |
| 加固 | 根文件系统只读、`/tmp` 用 tmpfs、`--cap-drop ALL`、`--security-opt no-new-privileges` |
| 生命周期 | 任务开始时创建，结束时销毁；会话文件留在共享目录，下次任务重新挂载 |

**启动延迟：** 创建容器通常在一秒左右。第一版不做预热池，实测后再决定。

**沙箱镜像预装清单（已定）：** 根据现有三个技能脚本的实际依赖确定，另外补了几个企业场景常用、且不需要联网的库。

| 类别 | 库 | 来由 |
|---|---|---|
| Office 文件 | openpyxl、python-docx、python-pptx、pypdf、reportlab | 现有技能直接使用 |
| Office 文件（兼容） | PyPDF2 | `office-io` 在 pypdf 不可用时回退到它，保留兼容 |
| 数据处理 | pandas、numpy | 表格汇总、统计 |
| 图表 | matplotlib + 中文字体（Noto Sans CJK） | 报告配图，沙箱无网络，字体必须内置 |
| 网络请求 | requests、httpx | 只给“直连技能”用，默认沙箱无网络时用不上 |
| 系统工具 | bash、coreutils、zip/unzip、jq | 技能脚本常用 |

不预装 LibreOffice（镜像会增大约 1 GB），需要格式转换时再评估。新增库走镜像版本发布，不允许任务临时 `pip install`。

**发现的一个问题：** `enterprise-skill-creator` 的校验脚本 `scripts/validate_skill.py` 直接 `import` 了平台代码（`core.skills`）。沙箱里看不到平台代码，这个技能会失败。处理办法：`enterprise-skill-creator` 升级为创造者门户（见 design-02 第 5 节），技能校验成为发布流水线里的“自动检查”，由平台代码执行，不在沙箱里引用平台代码。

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

- PostgreSQL 17，驱动 `pg` + 连接池，用 Kysely 写类型安全的 SQL。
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

**暂不做（已确认）。** 2.0 从空库开始。以后测试需要时，再写一次性导入工具：只读打开 1.x 的 SQLite 数据库，把部门和用户归到“手工录入”来源下，模型密钥用原主密钥解密后重新加密。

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
| `api_push` | 内部 HR / OA 等系统调用我们的接口推送部门和人员 | 有 |
| `dingtalk` | 钉钉通讯录同步 | 有（第一个第三方实现） |
| `api_pull` | 我们定时调外部系统接口拉取，后台配置字段映射 | 本期，钉钉之后 |
| `ldap` | 从 LDAP / AD 读取部门和人员 | 本期，钉钉之后 |
| `db_pull` | 只读访问 OA / HR 的人员表或中间表 | 本期，钉钉之后 |
| `wecom` / `feishu` | 企业微信、飞书通讯录同步 | 后期，按第 6.6 节的接口实现，不改核心代码 |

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

people            id, source_id, external_id, name, employee_no,
                  mobile_ciphertext, mobile_hash(用于关联查找), email,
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
- **手机号（已确认用作关联字段）：** 先统一格式（去掉空格和 `+86` 等前缀差异），再加密保存；另存一份带密钥的哈希值（HMAC）用来查找匹配，数据库里不出现明文手机号。后台只显示脱敏后的号码，如 `138****5678`。

### 6.4 账号如何与人员对上

SSO 登录时：

1. 按 `(provider, tenant, subject)` 找登录身份 → 找到就登录对应账号。
2. 找不到：在同一来源的人员里按 `external_id` 找（钉钉登录对钉钉通讯录）→ 找到就**自动开户**并绑定。
3. 还找不到：按管理员配置的**关联字段**跨来源匹配（**默认手机号**，也可改为工号或邮箱）→ 找到就自动开户。
4. 都找不到：拒绝登录，提示“你不在组织名单中，请联系管理员”。

- **首次登录自动开户（已确认）**，默认拿“普通员工”角色（第2层再细化按部门自动分配角色）。
- 这套匹配规则对所有登录方式通用：钉钉、企业微信、飞书、内部 OA、LDAP 都走同样的四步，只是第 1、2 步里的 provider 不同。
- **本地管理员账号永远可以用密码登录**，作为第三方登录故障时的应急入口。

### 6.5 离职与停用

人员在来源中被停用或删除时：

- 对应账号自动停用，已登录的会话立即失效。
- **正在运行的任务立即停止（已确认）**，排队中的任务取消。停止原因记为“人员已停用”，写入审计。
- 会话和成果保留，管理员可查看或转交。

### 6.6 可扩展接口：登录方式和组织来源

**目标：** 以后接企业微信、飞书、内部 OA、LDAP 时，只新增一个适配器文件，不改核心代码和数据库结构。

平台核心只认识两个接口：

```ts
/** 一种登录方式 */
interface LoginProvider {
  kind: string;                                    // dingtalk / wecom / feishu / oidc / cas / oa-ticket / ldap …
  start(req: LoginRequest): Promise<LoginStart>;   // 跳转地址或表单（LDAP 是账号密码表单）
  finish(req: LoginRequest): Promise<ExternalIdentity>;
}

interface ExternalIdentity {
  provider: string;            // 登录方式实例 ID
  tenant: string;              // 钉钉 corpId、企业微信 corpid、OIDC issuer …
  subject: string;             // 该登录方式里的唯一用户 ID
  sourceExternalId?: string;   // 能直接对上组织来源时填（如钉钉 userId）
  attributes: { mobile?: string; employeeNo?: string; email?: string; name?: string };
}

/** 一种组织来源 */
interface OrgSourceConnector {
  kind: string;                                    // dingtalk / wecom / feishu / ldap / api-pull / db-pull …
  fullSync(): AsyncIterable<OrgRecord>;            // 部门和人员
  watch?(onChange: (e: OrgChange) => void): Promise<void>;   // 可选：事件增量
}
```

- 核心代码（第 6.4 节的匹配、第 7.3 节的同步流程、停用处理、审计）只依赖这两个接口。
- **一个平台可以同时启用多个登录方式**（比如钉钉 + 本地密码 + 内部 OA），登录页按启用情况显示按钮。
- 同一家公司的钉钉，通常既是登录方式又是组织来源，所以 `dingtalk.ts` 同时实现两个接口；内部 OA 可能只提供登录，组织来自 API 推送。
- 每个适配器的配置项（应用 ID、密钥、地址、字段映射）用一份配置说明来声明，后台按它自动生成配置表单，不用为每个适配器单独写页面。

**适配器规划：**

| 适配器 | 登录 | 组织 | 适用网络 | 计划 |
|---|---|---|---|---|
| 本地密码 | ✓ | — | 全部 | 第一版 |
| 手工录入 | — | ✓ | 全部 | 第一版 |
| API 推送 | — | ✓ | 全部 | 第一版 |
| 钉钉 | ✓ | ✓ | 需出站访问钉钉 | 第一版 |
| 通用 OIDC / OAuth2 | ✓ | — | 全部 | 本期，钉钉之后 |
| LDAP / AD | ✓ | ✓ | 全部 | 本期，钉钉之后 |
| CAS | ✓ | — | 全部（蓝凌等） | 本期，钉钉之后 |
| OA 票据握手（通用） | ✓ | — | 全部（泛微、致远等） | 本期，钉钉之后，最优先 |
| 数据库拉取 | — | ✓ | 全部（直接读 OA / HR 的人员表或中间表） | 本期，钉钉之后 |
| 企业微信、飞书 | ✓ | ✓ | 需出站访问对方 | 后期 |
| SAML 2.0 | ✓ | — | 全部 | 按需 |

- 通用 OIDC / OAuth2 很重要：很多身份平台（如 Keycloak、Authing、各家 IAM）都支持它，配置就能接，不用写代码。

**国内 OA（泛微、致远、蓝凌）的情况：** 根据公开资料（多为开发者文章，版本差异大，对接时以客户 OA 版本的官方文档为准）：

| OA | 常见单点登录方式 | 组织同步 |
|---|---|---|
| 泛微 e-cology | 较新版本有私有的令牌方式（第三方先取令牌，再拼到 OA 页面地址上）；也有资料说支持 OAuth2 | 各版本接口不同，常见做法是调接口或读中间表 |
| 致远 A8 | 私有的票据握手：OA 生成票据带到第三方地址，第三方回调 OA 接口校验票据、取用户 | 有 REST 接口，需 AppId / AppSecret 换令牌 |
| 蓝凌 EKP | SSO 基于 CAS | 未查到可靠资料 |

结论：
- **国内 OA 大多不是标准 OIDC，而是各家私有的“票据 / 令牌握手”。** 所以除了 OIDC 和 CAS，钉钉之后最优先做一个**可配置的通用票据握手适配器**：在后台填写票据参数名、校验地址、请求方式、返回结果里用户名的字段路径，就能对接大部分 OA，不必每家写代码。确实对接不上的再写专用适配器。
- **要支持两个方向：** ①员工在 OA 门户里点“智能助手”图标，OA 带着票据跳到我们，我们校验后登录（国内最常见）；②员工直接打开我们的登录页，跳到 OA 登录后回来。
- **组织同步：** OA 的组织接口各家各版本都不一样，用“API 拉取 + 字段映射”或者“数据库拉取”（直接只读访问 OA / HR 的人员表或中间表）覆盖，后者和连接器的“客户数据库”能力共用同一套数据库驱动。

---

## 7. 钉钉接入

> 下面的接口名称来自钉钉开放平台的公开资料和开发者文章。开发时以钉钉官方文档为准，逐个实测后再定稿。

### 7.1 钉钉侧准备

- 在钉钉开放平台创建“企业内部应用”，拿到 `AppKey`、`AppSecret`、`CorpId`。
- 申请权限：通讯录部门信息读权限、成员信息读权限、**手机号读权限（已确认，用于关联人员）**。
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
- **增量同步：** 订阅钉钉通讯录事件（成员加入、变更、离职，部门新建、修改、删除）。用钉钉的 **Stream 模式**：我们的服务器主动连钉钉，不需要公网地址和入站端口（原因见第 2.1 节）。收到事件后按 ID 重新拉取该部门或人员的最新数据再写库，不直接信任事件内容。
- **兜底：** 每晚一次全量对账，弥补丢失的事件。
- **触发方式：** 后台“立即同步”按钮、定时、事件三种。每次同步记一条 `sync_jobs`，后台可以看新增、更新、停用数量和失败原因。
- **限流：** 遵守钉钉接口频率限制，失败指数退避重试。

### 7.4 关联字段

钉钉成员信息里有 `userid`（企业内唯一）、`unionid`、工号（`job_number`）、手机号等。默认：

- 钉钉登录对钉钉通讯录：直接用 `userid` 对 `external_id`。
- 跨来源（比如钉钉登录、HR 系统提供组织）：**用手机号关联（已确认）**。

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

整体仓库结构见 design-00 第 4 节（pnpm 工作区）。本文涉及的部分：

```
czon_agent/
├── apps/
│   ├── api/src/modules/
│   │   └── identity/                 # 账号、登录身份、组织模型、同步
│   │       ├── identity.module.ts
│   │       ├── matching.ts           # 账号与人员匹配规则（6.4）
│   │       ├── sync.ts               # 通用同步流程、标记不活跃
│   │       └── providers/            # 适配器，核心代码不引用具体适配器
│   │           ├── types.ts          # LoginProvider、OrgSourceConnector 接口（6.6）
│   │           ├── local.ts          # 本地密码
│   │           ├── manual.ts
│   │           ├── api-push.ts
│   │           └── dingtalk.ts       # 登录、全量同步、Stream 增量
│   └── worker/src/
│       ├── queue.ts                  # 任务领取与租约
│       ├── worker.ts                 # Worker 主循环
│       ├── events.ts                 # 事件写库 + Redis 转发
│       ├── runner/                   # Runner 接口、NativeRunner、ToolGateway（见 design-04）
│       └── sandbox.ts                # Docker 沙箱
├── packages/shared/                  # zod 数据结构、接口类型
├── db/migrations/                    # 001_init.sql …
├── sandbox/Dockerfile                # czon-sandbox 镜像（Python）
└── deploy/
    ├── compose.yaml                  # nginx、api、worker、postgres、redis
    └── nginx.conf
```

---

## 10. 已确认的决定（2026-12-08）

| # | 问题 | 决定 | 落在文档哪里 |
|---|---|---|---|
| 1 | 首次登录是否自动开户 | 自动开户；设计不能只考虑钉钉，要能扩展到其他第三方 | 6.4、6.6 |
| 2 | 离职时正在运行的任务 | 立即停止 | 6.5 |
| 3 | 关联字段 | 申请钉钉手机号权限，用手机号关联 | 6.3、6.4、7.1、7.4 |
| 4 | 1.x 数据迁移 | 暂不做，以后测试时再做 | 5.4 |
| 5 | 网络环境 | 内网是基础场景；钉钉不是必选，组织可以手工录入、内部系统 API 集成或 OA；模型也可能私有化部署 | 1、2.1、6.6 |
| 6 | 沙箱预装库 | 由我确定 | 4.1 |

**OA 单点登录方式（已答复）：** 客户常用泛微、致远、蓝凌。据此，钉钉之后最优先做通用票据握手适配器，其次 CAS、OIDC、LDAP，见第 6.6 节。

---

## 11. 实施计划与验收

每一步都在 `czon_agent2` 上提交，带自动化测试。

| 步骤 | 内容 | 验收 |
|---|---|---|
| M1 数据层 | PostgreSQL、迁移执行器、第 5、6 节的表；本地开发用 compose 起数据库 | 空库一键迁移成功；集成测试用临时数据库通过 |
| M2 API 与 Worker 拆分 | 任务表 + 租约、Worker 主循环、事件写库 + Redis 转发、SSE、停止、失联标记 | 两个 Worker 同时运行；同一请求重复提交只执行一次；杀掉 Worker 后任务变 `interrupted`；断线重连事件不丢 |
| M3 Docker 沙箱 | `czon-sandbox` 镜像，bash/read/write 进沙箱，资源限制，过渡期技能的凭据与网络声明 | 沙箱里读不到 `.env`、数据库、其他会话文件；无网络；超内存被杀不影响其他任务；现有三个技能能正常运行 |
| M4 组织模型与扩展接口 | 第 6.6 节的两个接口、本地密码、手工来源、`api_push` 来源、后台组织页面改造（来源标识、同步数据只读、按配置说明生成的适配器表单） | 推送部门和人员、全量结束后标记不活跃；手工与同步数据并存；手机号按哈希关联；人员停用后会话失效、运行中任务停止 |
| M5 钉钉适配器 | 网页登录、工作台免登、全量同步、Stream 增量、夜间对账 | 在测试钉钉企业里：扫码登录自动开户；新增、修改、离职人员在约 1 分钟内同步；钉钉代码全部在 `providers/dingtalk.ts`，核心代码里搜不到钉钉 |
| M6 单机部署与离线安装 | compose 一键部署、Nginx HTTPS、备份与恢复脚本（数据库 + 共享目录 + 主密钥）、离线安装包 | 在一台断网的服务器上，用离线包部署成功，接私有模型完成一次对话；从备份恢复后数据和文件一致 |

M1～M3 是底座，M4～M5 是身份。M3 完成后就可以和第2层（统一授权）并行设计。
