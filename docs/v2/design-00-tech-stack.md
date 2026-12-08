# czon_agent 2.0 设计文档 00：技术选型

- 状态：**已确认（2026-12-08）：平台统一用 TypeScript；Python 只留在沙箱里，跑技能脚本和文档、数据处理。**
- 日期：2026-12-08
- 问题：2.0 是新架构、不考虑历史包袱，后端是统一用 TypeScript，还是继续用 Python（FastAPI）？

---

## 1. 结论

**建议：平台（API、Worker、前端、手机端、应用 SDK、命令行工具）统一用 TypeScript；Python 只留在沙箱里，用来运行技能脚本和文档、数据处理。**

两种方案都能做成，这是一个取舍题，不是对错题。决定性的理由有四条：

1. **一套类型贯穿全平台。** 网页前端、手机端已经是 TypeScript；创造者门户生成的 Web 应用、给应用用的平台 SDK、给第三方智能体用的命令行工具，也都只能是 JavaScript / TypeScript。后端也用 TypeScript，接口的数据结构写一次（zod），前后端、手机、SDK、命令行全部共用，接口改了编译时就能发现不一致。
2. **hollysys 的经验可以借鉴。** hollysys 后端就是 TypeScript（NestJS + PostgreSQL + Redis），其中 MCP 连接与 OAuth、能力包上传检查和版本发布、积分预占与结算、组织目录同步、任务租约，都是 czon 2.0 要做的东西。借鉴它的设计，代码重新写（见第 5 节）。
3. **平台的工作主要是“调度和等待”。** 平台大部分时间在等模型流式返回、推送实时事件、调用连接器、读写数据库，这类高并发 I/O 正是 Node.js 擅长的。
4. **Python 的长处不会丢。** Python 强在数据处理、Office 文档、企业脚本，这些全部发生在沙箱里，而沙箱用什么语言和平台用什么语言无关。技能脚本照样是 Python。

---

## 2. 两个方案对比

| | TypeScript（建议） | Python（FastAPI） |
|---|---|---|
| 和前端、手机端、应用 SDK、命令行的关系 | 同一种语言，类型共用 | 两种语言，靠 OpenAPI 生成前端类型 |
| 可复用的现有代码 | 前端全部复用；hollysys 后端模块可移植 | czon 1.x 后端（智能体循环约 400 行、技能加载、工具策略） |
| MCP | 官方 TypeScript SDK 是参考实现 | 官方 Python SDK 也成熟 |
| 大模型调用 | `openai` 官方 SDK，兼容私有模型 | 同左 |
| 高并发 I/O（流式输出、SSE、连接器） | 强 | asyncio 也可以，但生态里同步库多，容易误用 |
| 数据处理、Office 文档、知识库文档解析 | 弱，放在沙箱里用 Python 做 | 强 |
| 客户数据库连接器 | MySQL、SQL Server、Oracle、PostgreSQL 都有成熟驱动；达梦、人大金仓需要验证（人大金仓大体兼容 PostgreSQL 协议） | 驱动都有，达梦官方提供 Python 驱动 |
| 语言数量 | 平台 TypeScript + 沙箱 Python（边界是容器，清楚） | 平台 Python + 前端 TypeScript（边界是 HTTP 接口） |

**两种方案其实都是两种语言。** 区别只在边界划在哪里：TypeScript 方案把边界划在“平台 / 沙箱”之间，Python 方案把边界划在“前端 / 后端”之间。前者的边界本来就因为安全原因存在，划在这里不增加额外成本。

---

## 3. 改用 TypeScript 的代价

- czon 1.x 的后端 Python 代码要重写：智能体循环、技能加载、工具策略、模型调用、会话存储，合计一两千行。但 2.0 的架构（PostgreSQL、API / Worker 拆分、沙箱、身份）本来就要重写这些部分，额外成本不大。
- 达梦等国产数据库的 Node.js 驱动需要先验证。如果不行，数据库连接器里的这一种可以用一个小的 Python 辅助进程来连，不影响整体。
- 知识库的文档解析（PDF、Word、PPT 拆分成段落）放在沙箱镜像里用 Python 做，由 Worker 当作后台作业调用。

---

## 4. 具体选型（如果确认 TypeScript）

| 部分 | 选择 | 说明 |
|---|---|---|
| 运行时 | Node.js 24 LTS | |
| 后端框架 | NestJS | 自带模块系统，正好对应设计文档 02 的“按模块组织”；hollysys 已在用 |
| 数据库 | PostgreSQL 17 + `pg` + Kysely（类型安全的 SQL 构建） | 迁移用编号 SQL 文件，和 hollysys 一致，不用重量级 ORM |
| 数据校验和共享类型 | zod | 前后端、手机、SDK、命令行共用 |
| Redis | ioredis | |
| 大模型 | `openai` SDK（OpenAI 兼容接口） | 私有模型和云模型统一 |
| MCP | `@modelcontextprotocol/sdk` | |
| Docker 控制 | dockerode | Worker 创建和管理沙箱 |
| 网页前端 | React + Vite（沿用 1.x） | |
| 手机端 | React Native（沿用 1.x） | |
| 沙箱镜像 | Python 3.12 + 设计文档 01 第 4.1 节的库 | 技能脚本、文档解析、数据处理 |
| 测试 | Vitest；集成测试用临时 PostgreSQL 和 Redis 容器 | |

**代码仓库结构（pnpm 工作区）：**

```
czon_agent/
├── apps/
│   ├── api/          # NestJS：登录、管理后台、提交任务、实时推送
│   ├── worker/       # 领取任务、智能体循环、沙箱、连接器
│   ├── web/          # 1.x 的 frontend/ 移过来
│   └── mobile/       # 1.x 的 mobile/ 移过来
├── packages/
│   ├── shared/       # zod 数据结构、接口类型
│   ├── sdk/          # 给创造者门户生成的 Web 应用用
│   └── cli/          # czon 命令行（第三方智能体提交技能和应用）
├── sandbox/          # 沙箱镜像（Python）
├── skills/           # 内置技能（Python 脚本 + SKILL.md）
├── db/migrations/    # 编号 SQL 迁移
├── deploy/           # compose、nginx、离线安装包脚本
└── docs/
```

---

## 5. 借鉴原则

- **重新设计，不拘泥于 1.x。** 1.x 只是一个小的核心诉求，没有考虑组织化扩展。2.0 的智能体运行时重新设计，借鉴 pi、DeepSeek Harness、Claude Code、Codex、WorkBuddy 的长处（见 [design-04-agent-runtime.md](design-04-agent-runtime.md)）。
- **取其精华，去其糟粕。** 这些工具大多面向个人，“信任本机全部权限”“配置放在个人电脑上”这类不适合组织化场景的设计不借鉴。
- **hollysys 借鉴设计，不照搬代码。** hollysys 底层依赖 CodeBuddy SDK，并且有很多适配那个客户的特殊处理（乐享座席、特定 OA 字段、WorkBuddy 积分等）。我们借鉴它验证过的流程和数据设计（任务租约、能力包生命周期、范围审批、MCP 三种凭据、额度预占结算、组织同步），代码按 2.0 的模块结构重新写。

设计文档 01、02 已经按 TypeScript 更新。
