# Claude 回答记录

每次回答原样追加在文末，最新的在最下面。

---

## 2026-12-08 · 回答 1：连接仓库

I've cloned the repo to `/Users/xilongfei/projects/czon_agent`. It's on the `main` branch, connected to `origin`, and the latest commit is `d251fa8 fix: show localized skill names in administration` (version 2026.11.20.2).

It's an internal company AI agent:
- **Backend:** Python and FastAPI. The entry point is `main.py`, with the core logic in `core/` and the CLI and server in `adapters/`.
- **Web frontend:** React, TypeScript and Vite. The source is in `frontend/`, and the built files go to `webui/`.
- **Mobile client:** React Native, in `mobile/`.
- **Other features:** login, roles and permissions, model management, Skills (`skills/`), built-in tools (`tools_builtin/`), live streaming output (SSE), plus voice and xiaozhi integrations.

I haven't installed dependencies or run it yet. What do you want to change? Tell me the goal or which part (backend, web, mobile, Skills…), and I'll read the relevant code first and then suggest a plan.

---

## 2026-12-08 · 回答 2：pull 并通读代码

我执行了 pull，本地已经是最新（还是 `d251fa8`）。下面是我对整体结构的理解，大约 6000 行 Python 加上 Web 前端和手机端。我只看了代码和 README，还没安装依赖，也没跑测试。

**核心执行流程**
- `core/agent.py`：一个不保存状态的智能体循环。每轮把对话交给大模型，模型要调用工具就执行工具、把结果放回去，直到模型不再调用工具，就返回最终回答。没有固定轮数上限，只限制总运行时间和连续出错次数，过程中可以随时停止。
- `core/llm.py`：用 OpenAI 兼容接口调用模型，支持流式输出和图片。模型的配置和密钥加密存在 SQLite 数据库里。
- `core/tools.py` 和 `tools_builtin/`：只有 4 个内置工具：`read`、`write`、`bash`、`activate_skill`。另有一套安全策略，对每次调用判断直接放行、需要确认还是拦截。
- `core/skills.py`：扫描 `skills/*/SKILL.md`，把技能目录放进系统提示，模型需要时再加载具体内容。技能可以用 zip 上传安装，现有 3 个：销售快查示例、企业技能生成器、办公文件读写。
- `core/runs.py`：后台任务调度，用线程池执行，默认最多 3 个任务同时跑、最多 32 个排队。事件会存进数据库，断线重连后能补齐。

**服务和用户界面**
- `adapters/server.py`：FastAPI 主服务（1700 行），包括登录、管理后台（用户、部门、角色、模型、技能、审计）、会话、任务、实时推送、上传下载、语音识别和朗读。
- `adapters/xiaozhi.py`：接入小智 MCP。
- `frontend/`：React 网页工作台、管理后台和大屏模式，支持多种语言。
- `mobile/`：React Native 手机客户端。

**几个明显的设计约束**
- 只能跑一个 WebUI 进程，并发靠线程池。
- 智能体能做的事主要靠 bash 加上技能脚本，不是把功能做成一个个专用工具。
- 数据库和 `.key` 密钥文件必须一起备份。

你说说想怎么改？比如是改智能体本身的能力、技能体系、权限，还是网页或手机端的体验。

---

## 2026-12-08 · 回答 3：与 WorkBuddy / DeepSeek Harness 的差别及改造思路

我把三边的资料都看过了：czon_agent 代码、你本地的 ai_hollysys，以及 WorkBuddy 企业版和 DeepSeek Harness 的公开资料。下面先对比差别，再整理你的思路。

## 一、功能差别

注意：WorkBuddy 和 DeepSeek Harness 的部分我只看了公开报道，没有实际用过，细节以官方为准。

| 维度 | czon_agent（现在） | WorkBuddy 企业版 | DeepSeek Harness |
|---|---|---|---|
| 定位 | 企业内部智能体（Python 自研） | 腾讯的 AI 办公工作台，加数字员工 | 开源的智能体运行底座，给开发者用，不是成品 |
| 运行底座 | 自研循环，只有 4 个工具（read/write/bash/skill） | 自家 Harness 内核 + CodeBuddy | 模型适配、工具、会话、循环全部可以插件替换 |
| 安全沙箱 | **没有**，bash 直接以服务账号权限运行 | 运行时沙箱、最小权限、出站管控 | 按操作系统用 Landlock / Seatbelt 隔离 |
| 连接器 | 只能靠 Skill 脚本自己写；小智 MCP 只用来对外提供服务，不能调用外部 MCP | 接入企业知识库和业务系统，共享 MCP 资产 | MCP 和插件 |
| 知识库 | 没有 | 对接腾讯乐享、腾讯文档、腾讯网盘 | 没有，需要自己接 |
| 身份/SSO | 本地账号 + 角色 + 部门 | 打通账号体系，有组织架构 | 没有 |
| Token 治理 | 用户/部门月额度 | 用量统计、成本分析 | 没有 |
| 技能治理 | 上传 zip，按角色授权 | 专属 Skill 配置 | 插件 |
| 应用/发布 | 没有 | 有垂类智能体，没看到自助发布 | 没有 |
| 定时/主动执行 | 没有 | 7×24 运行的数字员工 | 没有 |
| 子智能体 | 没有 | 多人多 Agent 协作 | 可以委派子智能体 |
| 部署 | 单进程 + SQLite | SaaS、VPC 专享、私有化 | 本地 |

**结论：** czon_agent 的智能体核心和对话体验（多会话、排队、语音、大屏、手机端）已经不错。要做成“企业主权”，缺的主要是治理层：身份、授权、连接器、知识、沙箱、生命周期。这些 ai_hollysys 已经踩过一遍坑，可以直接借鉴设计，但不用它的 TypeScript 代码和 WorkBuddy SDK。

## 二、你的思路，我按依赖关系重新排了一下

依赖关系是：后面的功能要用到前面的基础，所以顺序不能随便调。

```
第0层 底座加固 ── 数据库(SQLite→PostgreSQL?)、执行沙箱、审计
第1层 身份 ──── SSO(钉钉/企微/飞书/OA) + 组织人员同步 → 统一“谁是谁”
第2层 授权 ──── 一套统一的“资源可见范围”：全员 / 组织(含下级) / 个人 / 角色
                 资源 = 技能、连接器、知识库、模型、应用、定时任务
第3层 能力 ──── 连接器(MCP + API)  |  知识库(md wiki)  |  Token 预算
第4层 生产 ──── 技能制作与审核发布  |  Web 应用制作 + CI/CD 发布
第5层 自主 ──── 定时器 → 主动执行 → 自进化
```

**为什么先做身份和授权：** 你提的连接器、知识库、技能、应用、Token，每一个都要回答“谁能用”。ai_hollysys 最有价值的经验就是“能力和 MCP 共用一套范围选择器和服务端校验”。把这套统一授权先做好，后面每个模块只需要声明自己是一种资源，不会每个模块各写一套权限。

**各模块可以借鉴 ai_hollysys 的地方：**
- **连接器：** MCP 的三种凭证模式（企业共用密钥 / 员工个人密钥 / OAuth）、按组织开放范围、个人凭证加密存储、调用审计，这套直接照搬设计。
  - 金蝶、用友、SAP、Oracle 大多没有现成 MCP。建议做一个“API 连接器”：可视化填写接口地址和鉴权，或者导入 OpenAPI 文档，自动转成工具。这样 MCP 和 API 在模型看来是同一种工具。
- **SSO：** 借鉴它“统一工号贯穿登录和人事目录”的做法，以及目录全量加增量同步、定时同步。钉钉、企微、飞书各写一个身份适配器，共用一套组织模型。
- **Token：** czon_agent 现在只有月额度。可以升级成 ai_hollysys 的“任务预占 → 结算 → 释放”，再加上组织额度池。
- **技能制作：** 照它的流程：提交 → 自动检查（结构检查 + AI 检查）→ 人工审核 → 发布，再加版本和回退。展示信息和使用范围分开管理。
- **应用和 CI/CD：** 它的做法是受控模板 + 容器（gVisor）+ 健康检查后切换 + 失败保留旧版。这部分最重，建议放到后面。
- **自进化：** 我建议定义成“智能体提出改进，走审核流程再生效”。比如它发现某类任务反复失败，就自动起草一个新技能或修改提案，交给技能审核流程，不允许直接改线上的提示词或代码。企业环境里“自己改自己”必须可审计、可回退。

## 三、开工前需要你拍板的几件事

1. **数据库：** 现在是 SQLite + 单进程。要做多组织、连接器、知识库，我建议尽早换成 PostgreSQL；知识库检索也可以用 pgvector。要不要换？
2. **执行沙箱：** 接上 ERP 凭证之后，bash 不隔离的风险会很大。可以用容器或 gVisor 隔离每个任务，也可以先用系统级沙箱。这一步建议在接连接器之前完成。
3. **目标部署和规模：** 单台服务器私有化，还是要支持 K8s？大概多少用户？
4. **第一个落地场景：** 先接哪个 SSO、哪个业务系统？我建议拿“飞书或钉钉 SSO + 金蝶连接器”跑通一条完整链路，再横向扩展。

你先回复这几个问题。如果没有异议，我建议第一步做“第0层加固 + 第1层身份”。我会先写一份设计文档放进 `docs/`，跟你对齐后再写代码。

来源：[WorkBuddy 企业版产品页](https://cloud.tencent.com/product/workbuddy-enterprise)、[量子位：腾讯云发布 WorkBuddy 企业版](https://www.qbitai.com/2026/06/430758.html)、[腾讯新闻：WorkBuddy 企业版](https://news.qq.com/rain/a/20260608A07A7600)、[DeepSeek Harness 官方](https://deepseek.com/harness/en/)、[TheNewStack：DeepSeek Harness 开源](https://thenewstack.io/deepseek-harness-open-source-plugins/)、[Ollama 文档：DeepSeek Harness](https://docs.ollama.com/integrations/deepseek-harness)

---

## 2026-12-08 · 回答 4：回答同步到 GitHub

好的，记住了。从现在起，我每次回答都会原样追加到仓库的 `docs/claude-replies.md`，然后提交并推送到 GitHub 的 `main` 分支。之前的三次回答已经补进这个文件，也已经在本地提交。

**但是推送失败了：** 这台电脑没有 GitHub 推送凭证，报错是 `could not read Username for 'https://github.com'`。我想查一下有哪些凭证可用，那条命令被权限拦下了。请在你自己的终端里任选一种方式配置好，然后告诉我，我马上推送：

- 推荐：运行 `gh auth login`，按提示用浏览器登录 GitHub（要先装 GitHub CLI：`brew install gh`）。
- 或者：如果这台电脑的 SSH 公钥已经添加到 GitHub，就把仓库地址改成 SSH：
  `git -C /Users/xilongfei/projects/czon_agent remote set-url origin git@github.com:xi-pengfei/czon_agent.git`

推送成功后，在这里查看：https://github.com/xi-pengfei/czon_agent/blob/main/docs/claude-replies.md

上一条回答末尾有 4 个待拍板的问题：数据库、执行沙箱、部署规模、第一个落地场景。你可以一起回复。
