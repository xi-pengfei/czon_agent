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

---

## 2026-12-08 · 回答 5：安全沙箱是什么；补充需求；客户端与 computer use

### 一、安全沙箱是什么

**一句话：** 沙箱就是给智能体执行命令时套一个“隔离间”。智能体在里面只能看到、改到、连到我们允许的东西，出了事也只坏在隔离间里。

**为什么说现在没有：** 我核对了代码。
- `bash` 工具（`tools_builtin/shell.py`）直接在服务器上起子进程。用的是运行服务的那个系统账号，工作目录是项目根目录，并且**继承了服务进程的全部环境变量**。`main.py` 启动时会把 `.env` 读进环境变量，里面是金蝶、数据库、PledgeBox 等业务系统的凭据。
- `read` 工具（`tools_builtin/file_ops.py`）**不限制路径**，服务账号能读的文件它都能读。`write` 只能写 `workspace/`，但 `bash` 可以随便写。
- 现在唯一的防护是 `config.yaml` 里的 `tool_policy`：按关键词拦截（比如 `sudo`、`rm -rf /`），对 `rm`、`mv` 等要求确认。这是“黑名单”，不是隔离。换个写法就能绕过，比如用 `python -c "..."` 删文件，它是拦不住的。

**没有沙箱会怎样（举实际可能发生的例子）：**
1. **凭据泄露：** 用户问一句“帮我看看环境变量”，或者上传的文件里藏了一段诱导指令（提示词注入），模型就可能执行 `env`、`cat .env`、`cat data/czon_agent.key`，把 ERP 密码、模型密钥的加密 Key 显示在回答里。
2. **越权看数据：** 普通员工 A 可以让智能体去读 `workspace/users/` 下员工 B 的会话成果，或者直接读 `data/czon_agent.db`（里面有所有人的会话记录）。网页上的“按用户隔离”在 bash 面前不生效。
3. **误删、误改：** 模型理解错了，把共享工作区或项目代码删掉、改掉。黑名单只能挡最明显的几种写法。
4. **对外发数据：** 命令可以随意 `curl` 到外网，把公司数据发出去，没有出站管控。
5. **拖垮服务器：** 一个死循环或大内存脚本可以占满 CPU、内存或磁盘，所有人的任务一起卡住。

接上金蝶、用友、SAP 这些系统之后，这几条风险会从“可能泄露一些文件”变成“可能用企业账号去改业务单据”，所以我建议在做连接器之前先把沙箱做掉。

**有沙箱会是什么样：** 每个任务（或者每个用户会话）在一个独立的隔离环境里执行：
- **文件：** 只能看到自己这个会话的工作目录，以及被授权的技能目录（只读）。看不到项目代码、数据库、`.env`、其他人的文件。
- **凭据：** 环境变量是干净的。连接器的凭据不进沙箱；智能体通过“连接器工具”调用业务系统，由服务端代为带上凭据，并按这个用户的权限校验、记审计。
- **网络：** 默认不能上外网，只能访问白名单地址。
- **资源：** 限制 CPU、内存、运行时长、磁盘大小，超了就终止，不影响别人。
- **实现方式（由轻到重）：**
  - Linux 系统级沙箱（bubblewrap / Landlock）：最轻，单机就能用，启动快。
  - 每个任务一个 Docker 容器：隔离清楚，镜像可控，私有化部署常用。
  - gVisor / Firecracker：隔离更强，ai_hollysys 的应用运行就用的 gVisor。

我建议 czon_agent2 先用“Docker 容器 + 干净环境 + 网络白名单”，之后需要时再加 gVisor。

### 二、补充需求，我记下了

1. **PostgreSQL + 新分支 `czon_agent2`：** 同意。我已经在本地从 `main` 建好了 `czon_agent2` 分支，等能推送了一起推上去。之后 2.0 的开发都在这个分支上做，`main` 保持现在的 1.x 版本。
   - 有一个小问题：这个回答记录文件 `docs/claude-replies.md` 我还是放在 `main` 上更新，这样你打开链接看到的总是最新的。你如果希望它也跟到 `czon_agent2` 上，告诉我。
2. **组织来源三种并存：** SSO 导入（钉钉、企业微信、飞书）、手工录入（现在的方式）、开放 API 推送或拉取。设计上我会做成：
   - 一套统一的组织和人员模型（部门树、人员、任职、工号）。
   - 每条组织和人员记录标明**来源**（手工 / 钉钉 / 企微 / 飞书 / API）。同步来的记录默认只读，防止手工改了被下次同步覆盖；手工录入的可以随便改。
   - 登录（SSO）和组织同步是两件事：可以用钉钉登录、组织却从 HR 系统 API 同步，只要用工号或手机号这类统一标识对上就行。这是 ai_hollysys 里“统一工号”的经验。
3. **服务器部署后，怎么操作用户本地的文件和电脑：** 你说得对，**服务器上的智能体碰不到用户电脑**。要做 computer use 或者操作本地文件，就得在用户电脑上有一个东西替它动手。有三种做法：

| 做法 | 能做什么 | 不能做什么 | 成本 |
|---|---|---|---|
| A. 只用网页（现在） | 上传附件、下载成果 | 不能直接读写本地文件夹，不能操作电脑 | 无 |
| B. 网页 + 浏览器文件夹授权（Chrome / Edge 的 File System Access） | 用户选一个本地文件夹授权后，网页能读写这个文件夹 | 不能执行本地命令，不能控制其他软件；Safari 和 Firefox 不支持 | 小 |
| C. 桌面客户端（本地执行器） | 读写本地文件、执行本地命令、截屏和点击键盘鼠标（computer use）、操作本地的 Excel、ERP 客户端等 | 要开发、安装、升级、签名 | 大 |

**我推荐 C 的架构：“服务器是大脑，客户端是手”。**
- 客户端只是一个轻量的本地执行器，主动连到服务器（WebSocket），不需要开端口。
- 模型、权限、技能、连接器、Token 额度、审计**全部还在服务器**。智能体需要动本地时，服务器把“工具调用”（读文件、写文件、执行命令、截屏、点击）发给这个用户自己的客户端执行，再把结果传回来。
- 用户在客户端里设置允许访问哪些文件夹，危险操作在本地弹窗确认。管理员可以按角色决定谁能用本地执行、能用哪些本地工具。
- 技术上可以用 Tauri 或 Electron 做，Windows 和 macOS 都能出安装包。

**和现有安装包的区别：** 现在 `packaging/` 里的 macOS 和 Windows 安装包，装的是**整个服务端**（作为本机服务运行）。这样能碰本地文件，但每台电脑都是一个独立的小服务器，组织、权限、额度、审计没法集中管，不符合“企业主权”的思路。2.0 的客户端应该换成上面这种“只做手，不做大脑”的执行器。

**时间上**我建议客户端放在身份、授权、沙箱、连接器之后。因为它依赖统一的工具协议和权限体系，这两样做好之后，客户端就只是“多了一种执行位置”。

### 三、更新后的顺序（czon_agent2）

```
第0层 底座 ──── PostgreSQL + 服务端沙箱(Docker) + 统一工具协议 + 审计
第1层 身份 ──── 组织模型（SSO 导入 / 手工 / API 三种来源）+ SSO 登录
第2层 授权 ──── 统一资源范围（技能、连接器、知识库、模型、应用、定时任务、本地执行）
第3层 能力 ──── 连接器(MCP + API) | 知识库(md wiki) | Token 预算
第4层 生产 ──── 技能制作与审核发布 | Web 应用 + CI/CD
第5层 端侧 ──── 桌面客户端（本地文件 + computer use）
第6层 自主 ──── 定时器 → 主动执行 → 自进化
```

### 四、还需要你确认的

1. **部署规模：** 一台服务器私有化，还是要支持 K8s？大概多少用户？这决定沙箱用 Docker 还是 K8s Pod。
2. **第一个落地场景：** 先接哪个 SSO（钉钉 / 企微 / 飞书），哪个业务系统（金蝶？）。
3. **GitHub 推送：** 现在已经可以推送了。之前两条回答和 `czon_agent2` 分支都已推到 GitHub，以后每次回答都会自动更新到这个文件。

如果没有异议，下一步我在 `czon_agent2` 上写第0层和第1层的设计文档。

---

## 2026-12-08 · 回答 6：自研还是基于开源底座；hollysys 架构的衔接；computer use

### 1. 回答记录也同步到 czon_agent2

好的。从这条开始，每次回答都会同时更新到 `main` 和 `czon_agent2` 两个分支，两边的 `docs/claude-replies.md` 内容一样。

### 2. 从头自研，还是在 DeepSeek Harness / pi 这些开源底座上做？

**我的结论：平台层必须自研；智能体运行层继续用我们自己的轻量实现，但对外全部采用开源标准协议（MCP、Skills），computer use 这类重能力直接复用开源驱动。** 不把 DeepSeek Harness 或 pi 当底座。

先看清楚这些开源项目到底提供什么：

| | DeepSeek Harness | pi（badlogic/pi-mono） | 企业主权智能体需要的 |
|---|---|---|---|
| 智能体循环、模型适配、工具调用 | 有 | 有 | 需要，但这部分代码量不大（czon 现在约 400 行） |
| 沙箱 | 有（系统级） | **没有**，官方说明它没有权限系统，按启动用户的权限运行 | 需要 |
| computer use / 浏览器 | 有（实验性） | 没有 | 需要 |
| 组织、SSO、多用户权限 | 没有 | 没有 | **核心** |
| 连接器治理（凭据托管、按人授权、审计） | 只有 MCP 接入 | 没有 | **核心** |
| 知识库权限、Token 预算、技能审核发布、应用发布、定时任务 | 没有 | 没有 | **核心** |
| 设计目标 | 开发者在自己电脑上用的单用户工具 | 单用户编程助手 | 服务器上多人共用、集中管控 |

所以客观地说：**这些底座只能帮我们省掉“智能体循环 + 工具调用”这一块，大约占整个主权平台工作量的一到两成**。剩下的八九成（身份、授权、连接器治理、知识库、额度、审核发布、审计）无论选哪条路都得自己写。

为什么不把它们当底座：
- **成熟度：** DeepSeek Harness 目前还是开发者预览版，官方说配置在版本之间可能变化；computer use 是实验功能，第三方报道说暂时只支持 macOS、默认关闭。企业平台的底座跟着别人的 alpha 版本频繁变，代价很大。
- **形态不匹配：** 两者都是“一个人在自己电脑上用”的设计。改成“服务器上几百人共用、每个人权限不同”，要改的正是它们最核心的会话、工具、凭据部分，等于把底座拆了重装。
- **主权：** 运行层直接接触企业 ERP 凭据和业务数据，最好是我们自己完全读得懂、能审计、能修的代码。hollysys 已经有前车之鉴：依赖 WorkBuddy SDK 后，企业额度接口返回 401、积分自动同步一直“待确认”，卡在别人的黑盒里推不动。
- **语言：** pi 是 TypeScript；czon 是 Python，金蝶、Office 处理、数据分析这些企业脚本也是 Python 生态更顺手。

**但不等于什么都自己造。** 我们“自研平台、站在开放标准上”：
- **工具和连接器用 MCP 标准：** 市面上现成的 MCP 服务（钉钉、飞书、浏览器、数据库……）直接接，不用重写。
- **技能用 SKILL.md 标准格式：** czon 现在的格式已经兼容，开源社区的技能可以直接导入。
- **computer use 复用开源驱动：** 比如 Playwright MCP（浏览器）、Cua Driver MCP（桌面）。我们只负责“谁能用、在哪台电脑上用、要不要确认、记审计”。
- **运行层留一个接口：** 把“执行一个任务”抽象成一个可替换的运行器。将来如果某个开源底座真的成熟了，或者要做 Web 应用这种重编程任务，可以把它放进 Docker 沙箱里当一个“子执行器”调用（比如平台把“做一个 Web 应用”的任务交给沙箱里的编程智能体），而不需要整体迁移。

一句话：**平台是我们的，协议是开放的，重能力用开源组件，运行器可替换。**

### 3. hollysys 的 Nginx / Redis / Worker 机制和这里衔接吗？

**衔接，而且正好是 czon_agent2 换 PostgreSQL 之后要走的路。** czon 现在是“单进程 + 线程池 + SQLite + 文件锁”，只能跑一个进程、一台机器。hollysys 的结构是（见它的 `deploy/parallel-runtime.md`）：

```
员工 / SSO
   ↓
Nginx（HTTPS、静态页面、反向代理）
   ↓
API（可以开多个进程）──── Redis（登录临时状态、限流、多进程之间的实时消息转发）
   ↓
PostgreSQL（业务数据 + 任务表 + 任务租约）
   ↑
Worker 运行节点 A、B……（从数据库领取任务，执行，写回结果）
   ↓
每个任务一个 Docker 沙箱
```

czon_agent2 我建议照这个思路，但比 hollysys 更简单：
- **Nginx：** 照搬。负责 HTTPS、静态页面、关闭 SSE 缓冲。
- **API：** FastAPI，可以开多个进程。
- **PostgreSQL 当任务队列：** 和 hollysys 一样，由数据库管任务领取和租约（`SELECT … FOR UPDATE SKIP LOCKED`）。好处是任务状态只有一个权威来源，重复投递只执行一次（hollysys 已经验证过 40 条重复投递只触发一次外部调用）。
- **Redis：** 只做三件事：SSO 临时状态、限流、把 Worker 的实时输出转发给各个 API 进程（发布/订阅）。**不引入 BullMQ 之类的消息队列**（BullMQ 本来就是 Node 的，hollysys 里也只用于诊断）。
- **Worker：** 独立进程，可以部署在多台机器上，每个任务启动一个 Docker 沙箱。
- **共享文件存储：** 上传附件、成果文件、技能包放在共享存储，数据库只记索引和权限。

这样一台服务器也能跑（所有角色装在一台），人多了把 Worker 加到第二台、第三台，不用改架构。

### 4. DeepSeek Harness 的 computer use 是网页版吗？

**你没完全看错，但它的“网页版”和我们说的不是一回事。**
- 据第三方报道（我没能核对到 DeepSeek 官方的发布说明）：v0.1.6-alpha.1（2026-09-15）加入了实验性的 Browser Use 和 Computer Use。Browser Use 可以用 Playwright MCP、Chrome DevTools MCP 或 Stagehand；Computer Use 通过 Cua Driver MCP 或原生驱动控制本机，并截屏。报道说它目前只支持 macOS、默认关闭。Windows 版是社区插件。
- 关键在于：DeepSeek Harness 的“网页版”（`dsh web`）是**在你自己电脑上启动**的一个本地网页界面。它控制的是**运行它的那台电脑**。如果把它装在服务器上，它的 computer use 控制的就是服务器，而不是员工的电脑。

所以结论不变：**要操作员工自己的电脑，员工电脑上必须跑一个程序**。DeepSeek Harness 本身就是那个装在本机的程序。我们的桌面客户端（本地执行器）做的是同一件事，区别是大脑、权限和审计留在企业服务器上。实现时我们也可以直接复用它用的那些开源驱动（Cua Driver MCP、Playwright MCP）。

### 5、6. 已确认

- **沙箱：** Docker。
- **第一条落地链路：** 钉钉（SSO 登录 + 组织导入）+ 金蝶（第一个 API 连接器）。

### 7. 你的第 7 条是空的

是还没写完吗？补上我一起考虑。

### 还差一个信息

**部署规模：** 首个客户大概多少人使用、高峰同时有多少任务？是一台服务器还是多台？这决定第一版 Worker 和沙箱怎么配。不知道也没关系，我先按“一台服务器、一两百人、同时 5～10 个任务”来设计，之后可以横向加机器。

**下一步：** 你确认第 2 条的方向（自研平台 + 开放标准 + 可替换运行器）后，我就在 `czon_agent2` 上写第一份设计文档：整体架构（Nginx / API / PostgreSQL / Redis / Worker / Docker 沙箱）+ 钉钉身份和组织模型。

来源：[DeepSeek Harness 官方](https://deepseek.com/harness/en/)、[Ollama 文档：DeepSeek Harness](https://docs.ollama.com/integrations/deepseek-harness)、[v0.1.6-alpha.1 发布消息（X）](https://x.com/dlimeng1/status/2100128540079587768)、[DeepSeek Harness Computer Use 指南](https://aiprofitboardroom.com/blog/deepseek-harness-computer-use/)、[社区 Windows 插件 dsh-computer-use-win](https://github.com/Yu-tao-Li/dsh-computer-use-win)、[pi-mono](https://github.com/badlogic/pi-mono)
