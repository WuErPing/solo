# Solo

📄 [English Version](README.md)

Solo 是一个 AI 编程助手平台，通过安全、端到端加密的架构将您的本地开发环境与 AI 服务提供商连接起来。它由本地守护进程、用于远程连接的转发服务器、跨平台移动/网页应用以及 CLI 工具组成。

---

## 架构

### 系统架构

```mermaid
flowchart TB
    subgraph Clients["客户端层"]
        web["网页应用<br/>(Expo Router)"]
        mobile["移动应用<br/>(iOS / Android)"]
        cli["solo-cli"]
        usagebin["solo-usage"]
    end

    subgraph Bridge["App-Bridge (TypeScript)"]
        dclient["DaemonClient<br/>WebSocket 传输 · 转发 E2EE 传输<br/>运行时指标"]
        rpc["分域 RPC 模块<br/>代理 · 聊天 · 循环 · 日程 · tmux · 用量 · 版本"]
        e2ee["转发 / E2EE<br/>X25519 + XSalsa20-Poly1305<br/>EncryptedChannel"]
    end

    subgraph Network["网络层"]
        nginx["Nginx :443<br/>TLS 终止 · 反向代理"]
        relay["solo-relay :8081（仅本机）<br/>控制 · 数据 · 会话 · 缓冲 · 指标"]
    end

    subgraph Service["服务层 — 用户机器"]
        supervisor["solo-supervisor<br/>退出码重启 (42) · 版本切换 · 崩溃回退"]
        daemon["solo daemon :17612<br/>WS/HTTP 服务 · 会话 · 终端 · 工作区<br/>attention · sendqueue · activity"]
        agents["代理管理器<br/>Claude · Kimi · OpenCode · Pi · Codex<br/>TurnGuard · StallMonitor · 提供商注册表"]
        loop["循环引擎"]
        sched["调度引擎 + LLM 助手"]
        support["支撑服务<br/>memory · push · relayclient · usage · metrics · config"]
    end

    web --> dclient
    mobile --> dclient
    cli --> daemon
    usagebin --> daemon
    dclient --> rpc --> e2ee
    dclient -- "直连 WebSocket" --> daemon
    e2ee -- "wss (E2EE)" --> nginx --> relay -- "WebSocket" --> daemon
    supervisor --> daemon
    daemon --> agents
    daemon --> loop
    daemon --> sched
    daemon --- support

    style Service fill:#f0f7ff,stroke:#3b82f6
    style Network fill:#fff7ed,stroke:#f97316
    style Bridge fill:#faf5ff,stroke:#a855f7
    style Clients fill:#f0fdf4,stroke:#22c55e
```

> 视觉版本：[概览 PNG](docs/architecture/solo-system-architecture.png) | [概览 SVG](docs/architecture/solo-system-architecture.svg) · [详细 PNG](docs/architecture/solo-system-architecture-detailed.png) | [详细 SVG](docs/architecture/solo-system-architecture-detailed.svg)

### 核心组件

| 组件 | 目录 | 语言 | 职责 |
|------|------|------|------|
| **应用** | [`app/`](app/) | TypeScript / React Native | 用户界面 (iOS, Android, Web) |
| **应用桥接** | [`app-bridge/`](app-bridge/) | TypeScript | 客户端通信库 |
| **守护进程** | [`daemon/`](daemon/) | Go | 核心服务 — 管理会话、代理、循环和提供商连接 |
| **转发** | [`relay-go/`](relay-go/) | Go | 用于远程/移动访问的连接转发 |
| **CLI** | [`cli/`](cli/) | Go | 用于会话和代理管理的命令行工具 |
| **守护进程看护** | [`supervisor/`](supervisor/) | Go | 看门狗进程（`solo-supervisor`）— 按退出码契约拉起/重启 daemon，支持版本切换与崩溃回退 |
| **用量** | [`usage/`](usage/) | Go | 用量/配额追踪 CLI（`solo-usage`）及被 daemon 复用的提供商模块 |
| **协议** | [`protocol/`](protocol/) | Go | 共享协议定义 |
| **语法高亮** | [`packages/highlight/`](packages/highlight/) | TypeScript | 语法高亮库 |
| **Tmux 子系统** | `daemon/internal/server/session_tmux.go` | Go | Tmux 代理检测、窗格捕获、按键注入 |
| **SVG 预览** | `app/src/components/svg-preview*.tsx` | TypeScript | SVG 文件预览（移动端用 WebView，Web 端用原生渲染） |

---

## 技术栈

| 层级 | 技术 |
|------|------|
| 后端 | Go 1.25 · gorilla/websocket · creack/pty · slog |
| 前端 | Expo 57 · React Native 0.86 · React 19 · TypeScript |
| 状态管理 | Zustand · @tanstack/react-query · React Context |
| 样式 | Unistyles (动态主题) |
| 终端 | @xterm/xterm v6 |
| 加密 | X25519 密钥交换 + XSalsa20-Poly1305 (E2EE) |
| 测试 | Vitest · Playwright (E2E) · Go test |
| 部署 | Systemd · Docker · Nginx + Let's Encrypt |
| CI/CD | GitHub Actions · golangci-lint v2 · ESLint |

---

## 快速开始

### 前置要求

- [Go](https://go.dev/) 1.25+
- [Node.js](https://nodejs.org/) 20+
- [Expo CLI](https://docs.expo.dev/get-started/installation/) (用于移动/网页开发)

### 构建

```bash
# 构建所有 Darwin 二进制文件 (守护进程, 转发, CLI, usage, supervisor)
make darwin

# 构建 Linux 二进制文件 (守护进程, 转发, CLI, supervisor; 不含 solo-usage)
make linux

# 构建所有内容
make all
```

输出二进制文件放置在 `output/darwin/` 和 `output/linux/` 中。

### 开发

```bash
# 同时启动守护进程 + 网页应用
make dev

# 仅启动网页应用
make dev-web

# 仅启动守护进程 (必须先构建)
make dev-daemon

# 构建所有 Darwin 二进制并在 solo-supervisor 看护下重启守护进程
make restart

# 停止所有开发进程
make stop

# 以转发模式启动网页应用
make dev-web-relay

# 构建并在后台运行守护进程
make run-daemon

# 删除所有代理会话
make stop-all
```

- **守护进程** 监听 `127.0.0.1:17612`
- **网页应用** 运行在 `http://localhost:19000`

### 部署

```bash
# 部署转发服务器到远程服务器 (交叉编译、SCP、重启 systemd)
make deploy-solo-relay

# 配置本地守护进程使用转发服务器
make use-solo-relay

# 检查转发服务器和守护进程配置状态
make relay-status
```

### 测试、Lint、类型检查

```bash
# 完整 CI 流水线 (lint + test + typecheck)
make ci

# Go 测试 (所有模块，含竞态检测)
make test-go

# JavaScript / TypeScript 测试 (app + app-bridge + highlight)
make test-app

# Lint 所有 JS/TS 包
make lint

# TypeScript 类型检查
make typecheck

# 单独的 Go 模块测试
cd protocol && go test -short -race ./...
cd cli && go test -short -race ./...
cd daemon && go test -short -race ./...
cd relay-go && go test -short -race ./...
cd supervisor && go test -short -race ./...
cd usage && go test -short -race ./...
```

---

## 项目结构

```
solo/
├── app/                 # React Native / Expo 应用
├── app-bridge/          # 客户端通信库
├── cli/                 # Go CLI 工具
├── daemon/              # Go 核心服务
├── deploy/              # 部署配置 (Nginx, Systemd, env)
├── docs/                # 架构与产品文档
├── packages/highlight/  # 共享语法高亮包
├── protocol/            # Go 协议定义
├── relay-go/            # Go 转发服务器
├── scripts/             # 构建、CI 与语义校验脚本
├── supervisor/          # Go 守护进程看护器 (solo-supervisor)
├── usage/               # Go 用量追踪服务
├── Makefile             # 构建与开发命令
├── go.work              # Go 工作区
└── package.json         # Node.js 工作区根目录
```

详细文档请参见 [`docs/README.md`](docs/README.md)。

---

## 支持的 AI 提供商

- **Claude** — print / stream-json 模式
- **Kimi** — Wire 模式 (JSON-RPC 2.0 over stdio)
- **OpenCode** — SSE 模式
- **Pi** — JSON stream 模式 (stdio)
- **Codex** — print 模式（`codex exec --json`），支持原生会话恢复
- **Mock** — 仅开发/测试用途 (通过 `SOLO_ENABLE_MOCK_PROVIDER=1` 启用)

**计划中**: Cursor-Agent (Print 模式)。有关提供商集成研究和计划添加的内容，请参见 [`docs/providers/`](docs/providers/)。

---

## 会话记忆

守护进程将每个会话的每次用户/助手对话持久化到磁盘，格式为带 YAML 前置信息的 Markdown，为您提供 Solo 所做一切的本地、可查询的转录记录。

- **存储**: `~/.solo/memory/sessions/{YYYY-MM-DD}/{sessionID}/turns/{seq:04d}-{role}.md`
- **索引**: `~/.solo/memory/sessions.jsonl` (每个会话一行 JSONL)
- **流式处理**: 助手流式响应被合并为每个逻辑回合的**单个** `assistant.md` — 您不会因为一个答案而得到几十个文件。
- **脱敏**: OpenAI / GitHub / Anthropic / AWS 令牌和常见的 env-file 密钥在写入前会被替换为 `[redacted:<reason>]`。
- **隔离**: 记录器在 `SafeBridge` 包装器后运行，该包装器可以从 panic 中恢复并在重复失败时触发断路器，因此存储问题永远不会导致守护进程的主会话循环崩溃。

### 配置

会话记忆**默认开启**。要选择退出，请添加到 `~/.solo/config.json`：

```json
{
  "memory": { "enabled": false }
}
```

其他配置项 (`backend`, `root`, `retention_days`, `queue_size`, `overflow`, `redact.*`, `safe.failure_threshold`, `safe.failure_cooldown`) 记录在 [`docs/architecture/session-memory-persistence.md`](docs/architecture/session-memory-persistence.md) 中。

---

## 在 Web 和 Android 之间继续工作

- **连接主机**。在主机运行 `solo-cli daemon pair`，用 Android 扫码或粘贴配对链接。已通过 Solo Relay 配对的手机也能为浏览器扫码登录。已保存的主机离线时，可以重试或切换主机。
- **找到待办**。打开 **Inbox** 查看待输入、失败、运行中和有新回复的代理。窄屏底栏可切换 **Projects、Inbox、Recent、Tmux**。Web 端按 **Cmd/Ctrl + K** 可查找待审批请求、代理、已打开的标签页、项目和 tmux 会话。空间不足时，文件浏览器会浮在工作区上方，左右对照视图按 Diff 面板的实际宽度启用。
- **审批和复核**。核对主机和请求后再授权。未收到确认时，重连后先点 **Check status**。代理完成后可点 **Review changes** 查看工作区变更，其中可能包含你自己的修改，测试结果需要另行确认。
- **引用 Markdown**。点 **Draft** 打开可编辑的消息草稿。Android 上也可以点 **Select text**，长按复制原文后引用到最近的对话或新草稿。点 **Start in tmux…** 可预览主机、目录和命令。默认 **Reference** 模式在确认后启动 CLI，文本保留为未发送草稿。Claude 和 Codex 还支持 **Analyze** 和 **Follow instructions**，这两种模式会在确认时发送提示词。
- **管理 Android 通知**。在 **Settings → General → Notifications** 管理通知。完成消息预览默认关闭，需更新各主机的守护进程并重新连接才能应用偏好。**Send test** 只测试本机审批通道。详见[推送通知与审批](docs/architecture/push-notifications.md)。

## Tmux 仪表板

应用内置 Tmux 仪表板，可自动检测在 tmux 会话中运行的 AI 代理，并提供交互式控制。

### 代理检测

三层检测机制确保即使 `pane_current_command` 报告不同的进程名（例如 pi 报告为 `node`）也能识别代理：

1. **命令名** — 匹配 `claude`、`pi`、`kimi`、`kimi-cli`、`opencode`、`qodercli`、`cursor`、`codex`
2. **窗格标题** — Unicode 归一化（如 `π` → `pi`）配合词边界匹配
3. **子进程检查** — 通过 `pgrep`/`ps` 回退检测包装启动器

### 功能

- **新建会话** — 在仪表板输入会话名。通过 Markdown 启动时还会传入工作区目录和已核对的命令。
- **代理卡片** — 按代理名称分组，显示会话徽章（会话名、窗口、窗格），点击可筛选
- **非代理窗格显示** — 浏览和交互非代理 tmux 窗格（shell、编辑器等），按命令分组
- **命令历史** — 跟踪和显示发送给编程代理的最近命令，支持删除过期条目
- **会话管理** — 关闭（kill）tmux 会话，代理/窗格卡片带确认对话框
- **窗格内容捕获** — 上滑查看历史，返回底部继续跟踪新输出
- **草稿恢复** — 未发送的文本按主机、会话和窗格分别保存。看到 **Delivery unknown** 时，先检查窗格再点 **I checked**，Solo 不会自动重发命令。详见[恢复行为与存储范围](docs/architecture/tmux-pane-content-loading.md#13-keystroke-interaction-flow)。
- **终端主题** — 可配置的颜色主题（系统、深色、浅色、Bash、自动）用于窗格渲染
- **交互式控制** — 发送文本命令（带 Enter），或使用快捷操作按钮：
  - 方向键（↑↓←→）用于 TUI 菜单导航
  - Enter、Esc、Tab、Ctrl+C 用于控制
  - 数字键（1–4）用于 TUI 菜单选择

### 支持的代理

| 代理 | 检测方式 |
|------|---------|
| claude | 命令 / 标题 |
| pi | 命令 / 标题（π unicode）/ 子进程 |
| kimi | 命令 / 标题 |
| kimi-cli | 命令 / 标题 |
| opencode | 命令 / 标题 |
| qodercli | 命令 |
| cursor | 命令 |
| codex | 命令 |

---

## 定时自动化

从首页打开 **Ideas**，在指定主机上保存想法，再选择项目和启动时段，按一次、每天、工作日或每周执行。可指定 Kimi、Codex，或让 Auto 按套餐剩余额度选择。详见 [Idea 管理与任务队列](docs/product/ideas.md)。

Solo 内置时区感知的 cron 调度系统，用于运行 AI 代理的自动化任务。

- **时区感知 cron** — 用户以本地时区输入计划；表达式以 UTC 存储并直接在 UTC 中求值，避免双重转换 bug
- **友好的界面** — 创建、编辑、列出和查看定时任务，支持频率预设、时间输入和时区显示
- **执行预览** — 选择最近工作区和提供商，核对最多三次预计执行的本地时间。Cron 任务可点 **Show UTC expression** 查看 UTC 表达式。主机按固定 UTC 表达式调度，跨夏令时请重新核对本地时间。
- **代理定向** — 创建表单选用提供商，协议另支持指定现有代理或新代理模板
- **执行历史** — 每个定时任务的完整运行记录
- **自愈** — 守护进程加载时自动修复过期的 `nextRunAt` 值
- **日程助手** — 在对话面板中用自然语言创建和编辑定时任务（"Ask AI"），由主机配置的 LLM 提供商驱动；所有变更均为提案，经用户明确确认后才会应用

---

## 循环自动化

Solo 内置 LLM 驱动的循环系统，将定时任务进化为自治迭代循环。

- **完整 CRUD** — 从应用或 CLI 创建、查看、更新、运行、停止和删除循环
- **循环模板** — 创建前可核对工作目录、提供商、权限模式、验证命令和迭代上限。每次运行在模板下生成独立实例。切换屏幕布局时，表单草稿保留在内存中，创建前需重新核对权限。
- **应用界面** — 侧边栏中专用的循环列表、详情、实例详情和创建页面
- **CLI 命令** — `solo-cli loop ls|run|status|stop|update|delete`
- **提供商集成** — 循环使用现有 AI 提供商执行迭代步骤
- **执行跟踪** — 完整的运行历史、日志文件分离和状态监控

---

## 用量追踪

Solo 追踪你在各 AI 编码平台上的套餐用量、配额与额度余额，让你一眼掌握剩余额度。

- **`solo-usage` CLI** — 独立工具，从已配置的提供商拉取用量：
  - `solo-usage init` — 生成初始 `~/.solo/usage.json`（权限 `0600`；`--print` 预览模板，`--force` 覆盖）
  - `solo-usage fetch` — 并发查询所有已启用的提供商（`--provider` 过滤，`--json` 输出机器可读格式）
  - `solo-usage providers` — 列出已注册的提供商
- **支持的提供商** — Codex、Kimi、DeepSeek、Qoder 和小米 MiMo。可[复用本机 Codex、Qoder 登录态和 MiMo Code 密钥](docs/configuration.md#use-local-accounts-for-usage)，无需手动更新浏览器 Cookie。
- **应用内仪表板** — daemon 提供缓存快照（`usage/quota/list`，60 秒 TTL），供应用的用量页面展示各提供商配额、已用百分比和重置倒计时
- **轮换密钥** — 配置值支持 `${VAR}` 环境变量占位符和 `${file:/path}` 文件占位符，因此过期的会话 cookie 只需覆盖文件即可刷新（`pbpaste > ~/.solo/xiaomimimo.cookie`），无需改配置或重启 daemon

配置参考：[`docs/configuration.md`](docs/configuration.md#usagejson--usagequota-providers)。

---

## 守护进程看护与版本切换

`solo-supervisor` 是守护进程的看门狗，接管 daemon 进程的所有权，使版本升级和重启安全且自动化。

- **退出码重启契约** — daemon 用退出码 42 表示请求重启（立即重新拉起）；干净退出 (0) 会同时停止 supervisor；崩溃则按退避策略重新拉起 (ADR-003)
- **版本切换** — 构建产物发布到 `~/.solo/versions/`，由 `current` 指针指向生效版本；supervisor 每次 spawn 都重新解析二进制，因此切换版本只需写指针 + 退出码 42 (ADR-004)，可在应用的宿主页直接操作
- **崩溃回退** — 崩溃熔断器会将失败构建加入黑名单，并把 `current` 回写到最近可用的版本，坏版本不会让 daemon 无法启动 (ADR-005)
- **状态可见** — spawn 循环健康状态持久化到 `supervisor-state.json`，并通过 `list_daemon_versions` 呈现给 App

详见 [`docs/architecture/daemon-supervision.md`](docs/architecture/daemon-supervision.md)。

---

## CLI 参考

Solo 包含一个全面的 CLI (`solo-cli`)，具有以下命令组：

| 组 | 命令 | 描述 |
|----|------|------|
| **agent** | `ls`, `run`, `attach`, `send`, `stop`, `inspect`, `logs`, `mode`, `wait`, `archive`, `delete` | 代理生命周期和交互 |
| **daemon** | `start`, `stop`, `restart`, `status`, `pair` | 守护进程服务管理 |
| **loop** | `ls`, `run`, `stop`, `status`, `update`, `delete` | 循环自动化管理 |
| **provider** | `ls`, `models` | 提供商和模型发现 |
| **顶层命令** | `onboard`, `shortcuts` | 初始化和键盘快捷键 |

---

## 安全

- **端到端加密**: 客户端和守护进程之间的所有通信都使用 X25519 密钥交换 + XSalsa20-Poly1305 进行加密。
- **配对链接**: 通过 `https://solo.up2ai.top/#offer={base64url(ConnectionOfferV2)}` 进行安全配对。

---

## CI/CD

该项目使用 GitHub Actions。`ci.yml` 在 push/PR 到 main 时运行；E2E 在独立的每日工作流中运行。

| 任务 | 工作流 | 触发条件 | 步骤 |
|------|--------|---------|------|
| **Go** (矩阵: protocol, cli, daemon, relay-go, supervisor, usage) | `ci.yml` | push/PR 到 main | `go mod verify` → `go build` → `go test -short -race -coverprofile` → `golangci-lint v2` → Codecov 上传 |
| **JS** | `ci.yml` | push/PR 到 main | `npm ci` → lint (app, app-bridge, highlight) → typecheck → test (app + app-bridge 单元测试) → Codecov 上传 |
| **arch-boundaries** | `ci.yml` | push/PR 到 main | `scripts/check-arch-boundaries.sh` — 强制 Go 模块边界 |
| **E2E** | `e2e-nightly.yml` | 每日 02:00 UTC + 手动 | Playwright E2E (44 个测试规格) 含 daemon/relay/Metro globalSetup |

另有 `semantic-check.yml` 工作流，对带标签的 PR 运行建议性 LLM ADR 一致性检查。

---

## 文档

- [文档索引](docs/README.md) — 所有文档的主索引
- [架构概览](docs/architecture/README.md)
- [组件规范](docs/architecture/components.md)
- [数据流与会话生命周期](docs/architecture/data-flow.md)
- [会话记忆持久化](docs/architecture/session-memory-persistence.md)
- [代理停滞检测](docs/architecture/agent-stall-detection.md)
- [推送通知](docs/architecture/push-notifications.md)
- [Android 构建与真机验证](docs/release/mobile-app.md)
- [日程助手](docs/architecture/schedule-assistant.md)
- [守护进程看护](docs/architecture/daemon-supervision.md)
- [部署指南](docs/architecture/deployment.md)
- [产品功能](docs/product/features.md)
- [2026 路线图](docs/product/roadmap-2026.md)
- [技术分析](docs/analysis/README.md)

---

## 许可证

[MIT](LICENSE) — Copyright (c) 2026 ErPing Wu
