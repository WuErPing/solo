# Solo - Product Feature Detailed Analysis

> Web、Android 及配套守护进程的版本变化见 [v0.20.0 更新说明](../../CHANGELOG.md#0200---2026-12-30)。
> [Web 与 Android 验证记录](../verification/reports/web-android-2026-12-25.md)列出了自动化覆盖范围和真机检查结果。

## Product Overview

**Solo** is an AI-driven development assistant platform with a full-stack architecture:

- **App** (React Native/Expo): Cross-platform client (iOS/Android/Web)
- **Daemon** (Go): Core server, manages AI Agents, sessions, workspaces
- **CLI** (Go): Command-line tool for managing daemon and agents
- **Relay** (Go): WebSocket relay service with end-to-end encryption (E2EE)
- **Protocol** (Go): Communication protocol definitions
- **Supervisor** (Go): Daemon watchdog — spawn/respawn daemon, crash-breaker fallback (see [`docs/architecture/daemon-supervision.md`](../architecture/daemon-supervision.md))
- **Usage** (Go): Quota/usage tracking module + `solo-usage` CLI

## 首页与主机

- 已配对的 Android 和 Web 从根路径进入 **Home**。即使主机离线，也可以查看已保存的主机和连接状态。首次使用仍显示配对引导，直接打开的页面链接保留原目标。
- **Continue** 在上次工作区仍可用时显示。**Inbox、Usage、Tasks** 汇总多台主机。多台主机在线时，从全局 **Tasks** 点 **New** 会先选择目标主机。从单台主机卡片可进入 **Projects、Recent、Tmux**，点主机名称打开连接设置。离线的主机可以直接点 **Retry** 重连。
- **主机重连**。连接中断后立即重试，前 3 秒静默恢复，之后显示「正在重连」。断线满 15 秒且至少 3 轮探测失败后，页面才提示离线。同一轮的直连和 Relay 都失败只计一次。后台会继续重试，回到前台、切换网络或点 **Retry** 会立即重新探测。断线期间可继续编辑已打开的 Idea，重连后再保存。
- **Projects** 和左上角侧栏显示同一台主机的完整项目列表，项目总数和排列顺序一致。一个项目有多个工作区时，展开即可选择工作区，两处共享折叠状态。**Continue** 可直接回到上次的工作区，对应项目仍在完整列表里。
- 单台主机的 **Projects、Inbox、Recent、Tmux、Usage** 和工作区共用左上角菜单。手机上点菜单展开侧栏，点同一位置的 **Close menu** 或按 Android 返回键收起，当前页面保持不变。桌面端用侧栏图标展开或折叠侧栏。
- **切换主机**。在 **Projects、Inbox、Recent、Tmux、Usage、Loops、Schedules** 点左上角带下拉箭头的主机名，选择另一台已配对的主机后继续查看同一类列表。**Inbox、Tmux、Usage** 也可以选 **All hosts**。点当前主机或按 Android 返回键只收起选择器。从侧栏切换时，工作区和代理详情分别回到目标主机的 Projects 和 Recent，原主机的目录筛选、会话和新建参数不会带过去。
- 跨主机汇总页、详情页和新建工作区的左上角箭头返回上一页。没有浏览历史时，日程详情返回当前主机的 Tasks，循环详情返回原模板列表。紧凑布局的项目设置详情也遵循这条规则。
- 在工作台底栏、侧栏或详情页顶栏点 **Home** 返回首页。桌面客户端保留启动时恢复上次页面的行为。
- 主机连接后自动同步并保存 hostname。手动设置的别名在重连时保留。尚未提供名称的旧主机暂时显示为 **Host 1** 等，路由和配对仍使用原有 ID。

## Core Feature Modules

### 1. AI Agent 系统

#### 1.1 Agent Lifecycle Management
- **Create/Delete/List Agents**: Manage agents via CLI or App
- **Start/Stop/Attach**: Support background execution and interactive sessions
- **State Management**: initializing → idle ↔ running → error/closed
- **Persistence**: `~/.solo/agents/` JSON storage
- **Session Recovery**: Restore agent state from persistence handle

#### 1.2 Multi-Provider Support
Currently built-in 5 providers:
- **Claude**: Integrated via CLI `--print --output-format stream-json`
- **Kimi**: Wire mode (`kimi --wire`), JSON-RPC 2.0 stdio communication, EventPump, dynamically reads `~/.kimi/config.toml` model list (~703 LOC, 28 executed test cases)
- **OpenCode**: SSE `/global/event` event stream, full reasoning/thinking support
- **Pi**: Minimal terminal coding harness
- **Codex**: auto / full-access modes

**Development-only**: **Mock** provider (opt-in via `SOLO_ENABLE_MOCK_PROVIDER=1`)

Removed providers: Copilot
Planned providers: Cursor-Agent (Print mode), Generic ACP, ACP Agent

#### 1.3 Streaming Event Processing
- **Stream Coalescer**: 200-500ms dynamic window, reduces WS message volume
- **Coalescer Flush**: Critical event forced flush mechanism
- **Duplicate Detection**: Character length tracking + content_block_delta index marking
- **Dispatcher Priority**: Critical / SemiCritical / Normal three-level queue
- **MessageID Propagation**: All providers (Claude, Kimi, OpenCode, Pi, Mock) carry unique `MessageID` when generating `user_message`, used for backend timeline idempotent deduplication
- **Timeline Deduplication**: `InMemoryTimelineStore.Append()` precisely compares the last record by type (`MessageID` → `Text` → `CallID+Status`), preventing duplicate writes during multi-device sync

#### 1.4 Agent 监控
- **Agent Watchdog**：35min 超时中断卡住任务
- **Startup Crash 检测**：100ms 启动崩溃检测
- **Zombie 进程预防**：WaitForExit + SIGTERM-first 关闭
- **Process Manager**：管理 Agent 进程生命周期

### 2. 会话系统 (Session)

#### 2.1 WebSocket 连接管理
- **Multi-socket 架构**：Session 与单一连接解耦，支持并发多端
- **Grace Period 重连**：断线续传 + grace buffer 关键消息重放
- **WebSocket Ping/Pong**：
  - 直接连接：5s 间隔 + 60s mobile timeout
  - Relay 连接：禁用 Layer 1（避免 E2EE 冲突），保留 Layer 2 JSON keepalive
- **消息队列**：无界 sendQueue 替代固定 channel，解决背压问题

#### 2.2 会话状态管理
- **Timeline Store**：内存存储 + 分页查询
- **Timeline Hydration**：从 provider 懒加载历史
- **Activity Tracker**：客户端活动追踪
- **Attention Policy**：Agent 状态变更时向所有 Session 广播
- **Multi-client Sync**：多个 Session 共用全局 timeline store，后端幂等写入 + 客户端 seq gate 确保一致性

#### 2.3 消息处理
- **user_message 处理**：非 coalescable 事件直接存储和转发
- **关键事件保护**：sendQueue 满时保护关键生命周期事件不被丢弃
- **消息优先级**：Critical / SemiCritical / Normal

### 3. 工作区系统 (Workspace)

#### 3.1 工作区管理
- **Workspace 注册表**：文件持久化
- **Project 注册表**：项目根目录追踪
- **Git 工作流**：分支检测、dirty 状态
- **Workspace 设置**：setup 命令执行
- **Project Config 读写**：solo.json 原子读写 + revision 冲突检测

#### 3.2 终端系统
- **PTY 终端**：creack/pty 实现
- **二进制帧协议**：opcode-based
- **多终端支持**：slot 路由
- **终端调整大小**：SIGWINCH
- **Terminal Output Coalescer**：减少 WS 消息量

#### 3.3 文件操作
- **File Explorer**：list/read/write/delete 完整实现
- **Script Proxy**：HTTP 反向代理
- **Script 运行时存储**：运行时信息持久化

#### 3.4 从 Markdown 开始任务

| 操作 | 确认后发生什么 |
|------|----------------|
| **Draft** | 打开带文件路径的代理草稿，编辑后自行发送。 |
| **Select text**（Android） | 长按复制原文，再点 **Quote copied text in last chat or new draft**。应用核对剪贴板文本是否出现在当前文件中，再把引用加入最近的对话或新草稿。点 **Done** 可恢复链接点击。 |
| **Start in tmux… → Reference** | 核对主机、工作区目录和命令。点 **Start with unsent draft** 会启动 CLI，文件路径或编辑后的文本留在输入框。 |
| **Analyze** 或 **Follow instructions** | 对支持初始提示词的 Claude 和 Codex，点 **Start and send prompt** 会启动 CLI 并立即发送。前者请求只分析，后者请求执行文件里的指令。提示词本身不限制工具权限。 |

带额外参数的历史命令按预览原样启动。**Prefer this CLI on this host** 只记住该主机上可保存的 CLI 名称，每次启动仍需确认。

### 4. Push 通知系统

- **通知去向**。守护进程检查过去 180 秒内活跃的可见客户端。用户已在查看目标代理时抑制提醒，否则优先通知最近活跃的可见客户端。没有符合条件的客户端时，审批、错误和完成事件可触发 Expo 推送。
- **通知隐私**。Android 的 **Settings → General → Notifications** 可打开系统通知设置，分别管理 Approvals、Errors、Completions。**Completion previews** 默认关闭，开启后助手文本可能出现在锁屏上。每台主机更新并重连后才能应用偏好。**Send test** 只验证本地审批提醒。
- **跨端审批**。通知携带的主机、代理和请求标识用于定位审批卡片。主机离线时可选 **Retry** 或 **Go to Inbox**。缺少主机标识或主机已移除时回到全局 Inbox。较宽的授权选项收在 **More options · broader permissions** 下。
- **审批结果**。客户端等待主机确认。若未确认，先重连并点 **Check status**。请求已处理或过期时不再提供审批按钮。详见[推送与审批流程](../architecture/push-notifications.md)。

### 5. 任务与调度

**Ideas** 存放指令，**Tasks** 管理执行。首页显示各主机正在执行、等待额度和排队的任务总数。侧栏打开当前主机的 Tasks，可切回所有主机。列表按状态、主机或关键词筛选。打开条目后可查看执行详情。

**Tasks → New** 支持立即、单次、周期、Cron 和分钟间隔。新任务按表单保存的时区执行。可选 **Verify & retry**，用命令或新 Agent 会话验收，设置总尝试次数和超时。只有明确未通过才进入下一次修复。运行记录展示每次尝试的结果及反馈。详见 [Ideas 与 Tasks](ideas.md)。

Tasks 保留旧日程与循环模板的原始 ID 和历史。下文 5.1 至 5.5 描述原有日程和自然语言助手使用的规则。

#### 5.1 原有日程
- **Cron 调度**：标准 cron 表达式支持
- **固定间隔调度**：毫秒级间隔配置
- **时区感知**：用户本地时区输入，UTC 存储，本地时间显示
- **Agent 目标**。创建表单选择可用的提供商。协议还支持指定现有代理或提供新代理模板。
- **执行历史**：完整运行记录追踪

#### 5.2 前端实现
- **创建与编辑**。从当前主机最近使用的工作区中选择目录，或手动填写。核对主机、提供商、工作目录、权限提示、次数上限及到期时间。
- **执行预览**。表单按所示时区列出最多三次预计运行时间。固定间隔从预览时刻推算，实际执行以主机为准。点 **Show UTC expression** 可展开 Cron 表达式。
- **时间换算**。预设支持非整小时偏移和周计划跨日。例如上海时间周一 00:30 对应 UTC 周日 16:30。主机按保存的 UTC 规则执行，夏令时变化或复杂自定义表达式需核对预览。详见[调度创建流程](../analysis/create-schedule-flow.md)。
- **列表屏幕**：调度任务管理和状态监控
- **时间显示**：本地时区 24 小时格式（zh-CN locale）

#### 5.3 后端实现
- **协议层**：ScheduleCadence 包含 timezone 字段
- **Cron 解析**：UTC 表达式直接评估，避免双重转换
- **自愈机制**：fixupNextRunAt 修复存储的过期值
- **持久化存储**：JSON 文件存储调度配置

#### 5.4 工具函数
- **detectTimezone**：检测用户 IANA 时区
- **cronToUTC**：本地时区 cron 转 UTC
- **cronFromUTC**：UTC cron 转本地时区
- **describeCron**：生成友好调度描述文本

#### 5.5 日程助手 (Schedule Assistant)
- **自然语言创建/编辑**：对话面板中用一句话创建、编辑、暂停、恢复、删除日程。从 **Tasks → Describe schedule** 打开助手，也可以从旧日程的编辑窗口进入。
- **确认卡片 (Confirm Cards)**：LLM 只产出提案（proposal），所有变更经结构化卡片确认后才走现有 `schedule/create|update|pause|resume|delete` RPC；update 卡片显示字段级 diff
- **主机默认 LLM 提供商**：解析使用主机 Settings → General → LLM Providers 中的默认提供商（第一个启用的提供商 + 其 `isDefault` 模型）；设置表单现可编辑 models 列表（逗号分隔 ID）
- **澄清循环 (Clarify Loop)**：名称歧义或信息不足时返回澄清问题与候选列表，绝不猜测
- **提供商指示器**：面板头部显示当前解析的 provider + model（来自 `schedule/assist` 响应回显）
- **无提供商引导**：未配置 LLM 提供商时显示设置卡片，深度链接至 `/settings/general`
- **安全不变式**：daemon 解析路径不触碰日程存储；执行路径（Target Agent）完全不变
- **E2E 覆盖**：Playwright + stub LLM endpoint 5 个用例（无提供商引导卡、创建+确认含 UTC 转换、更新 diff、歧义澄清、编辑模态框内 Ask AI 更新）

#### 5.6 旧循环任务 (Loops)

从 **Tasks** 打开已有模板。原有深链接和 CLI 保留创建能力。

- **创建**。填写提示词，选择工作目录，设置迭代上限和可选的验证命令。**Run summary** 汇总主机、目录、代理与权限。支持的模式中优先使用 `default` 或 `auto`，其余情况需明确选择。无可选模式时需勾选确认，允许主机选择自主程度最高的模式。
- **草稿**。按主机在内存中保留未完成的 Loop 表单，切换窄屏和桌面布局时保留提示词、工作目录、验证命令等字段。授权选择不写入草稿。创建成功或明确取消后清除。
- **运行**。模板保存配置，每次运行生成独立实例。重跑后可分别打开各次实例查看状态。查看、更新或删除时区分模板 ID 和实例 ID。

#### 5.7 Idea 管理与任务队列

从首页或侧栏的 **Ideas** 进入主机收集箱，也可从 **Tasks** 查看排期。选择主机后新建、编辑、搜索或删除 Idea。保存后点 **Schedule** 再确认项目、启动时段、周期、提供商与额度门槛。已排期的 Idea 可点 **Edit** 修改标题和指令，原排期、暂停状态及运行记录都保留。任务由主机执行，手机断开后仍可运行。详见 [操作说明与异常处理](ideas.md)。

### 6. Relay 中继系统

#### 6.1 Go Relay (relay-go)
- **WebSocket 中继**：控制通道 + 数据通道
- **E2EE 加密**：端到端加密通道实现
- **会话管理**：Session Manager 管理连接
- **Nudge 机制**：Cloudflare 半开连接应对
- **CORS 支持**：可配置跨域来源
- **Prometheus 指标**：sessions、connections、messages 监控

#### 6.2 连接适配
- **Relay 连接识别**：通过 E2EEConn 类型识别
- **Layer 1 Ping 禁用**：避免与 E2EE 状态机冲突
- **dataSocketOpenTimeout**：60s（防止长 thinking 阶段过早断开）

### 7. App 客户端功能

#### 7.1 核心界面
- [Agent Center](agent-center.md)。从首页查看各主机提供商和会话的状态，按能力打开原会话、进入 tmux、查看独立进程或确认恢复历史。
- **Inbox**。可切换当前主机、其他主机或 **All hosts**。按 Needs input、Failed、Running、New reply、Idle 分组，组内最近活动在前。紧凑布局下，主机页面底栏可切换 Projects、Inbox、Recent、Tmux。侧边栏支持固定 Tmux。
- **Tmux Dashboard**：自动检测 tmux 会话中的 AI 代理，提供交互式控制
  - 三层代理检测（命令名 / 窗格标题 Unicode 归一化 / 子进程检查）
  - **Agents、Other Panes、History** 固定在顶部。默认优先展示有内容的标签，点当前标签回到列表顶部。各标签单独保留搜索和筛选条件，标题数字是该范围的总数，筛选后另显示匹配数。点 **Clear filters** 清除当前标签的本地条件。
  - **Agents** 按代理名称筛选，**Other Panes** 按命令筛选。两处均可搜索会话、窗口、路径和窗格 ID，可点文件夹图标选择工作目录。点卡片进入文本终端，点显示器图标进入 xterm。离线时可点 **Retry** 重连。
  - 点 **New** 输入会话名。从项目入口创建时使用该项目目录，全局视图可选择在线主机。创建结果未确认时，先检查会话列表再决定是否重试。
  - 全屏 Pi 的历史记录由 Pi 管理。文本窗格滚到顶部后再下拉一遍可查看上一屏，滚到底部后再上滑可查看下一屏。也可以点 **Earlier**、**Newer** 或 **Latest**。翻页会同步改变主机上 Pi 的阅读位置。右下角的箭头只回到当前屏底部。
  - 文本和 xterm 窗格共用输入草稿，按主机、会话名、窗格 ID 和进程 PID 隔离。文本窗格另保存历史阅读位置。恢复和发送前均检查目标。详见[窗格恢复与发送](../architecture/tmux-pane-content-loading.md#13-keystroke-interaction-flow)。
  - **Delivery unknown** 表示没有收到发送结果。先检查窗格，点 **I checked** 后再决定是否重发。可用 **Copy draft** 复制草稿，或 **Choose pane** 重选窗格。
  - **Interrupt (Ctrl+C)** 中断当前操作。**Clear** 需要确认才会发送 `/clear`。
  - **History** 展示主机上检测到的代理启动命令，不受项目目录限制。长命令可展开，点 **Copy** 复制全文。点 **Run** 并确认目标主机和命令后，在来源主机新建会话。运行中的命令被删除后可能再次被扫描到。
  - 点卡片的 **×** 会先确认会话和主机。确认关闭会停止该会话的全部窗口和窗格。
  - 文本窗格顶栏分两行显示代理、窗格 ID 和会话名。打开 **⋮** 可查看完整会话名、主机和窗口，选择文字、收起输入区或切换主题。关闭 **Auto** 后可在菜单内点 **Refresh**。
  - 默认读取最近 200 行，刷新间隔随活动程度变化，分别为 150ms、1s 和 5s。停在底部时跟随新输出，上翻后保持当前画面。看到 **New output** 时可点按回到底部。暂时无法刷新时保留上一帧并提示错误。
  - 懒加载历史（滚动驱动，每次 200 行，最大 5000 行）
  - 自定义终端主题（`system` / `dark` / `light` / `bash` / `auto`）
  - ANSI 文本渲染（状态栏支持 ANSI 颜色）
  - 卡片显示会话名、窗口名、窗格 ID、进程 PID 和最后活动时间。
  - 256 色调色板检测（`detect-ansi-colors.ts`）
  - 全屏窗格页面（替代底部弹窗）
  - 点输入框左边的时钟可查看当前主机的常用输入和启动历史。点记录只会填入输入框。Qoder 等支持快捷命令的代理可点 **/** 打开建议，选中的命令会放在现有正文或文件路径前。
  - 发送按钮原位显示发送进度。对勾表示 tmux 已收到输入，任务进度以终端输出为准。
  - ErrorBoundary 崩溃保护
  - 快捷操作按钮：方向键（↑↓←→）、Enter、Esc、Tab、Ctrl+C、数字键（1–4）
  - 支持代理：claude、pi、kimi、kimi-cli、opencode、qodercli、cursor、codex
- **Schedule Dashboard**：Cron 调度任务管理（创建、编辑、列表、详情）
  - 频率预设、时区感知输入、UTC 存储 / 本地显示
  - 选择提供商和工作目录，预览执行时间
- **Usage Dashboard**：跨平台用量/配额仪表板
  - 按提供商展示配额、已用百分比、用量/上限和重置倒计时
  - 数据来自 daemon 的 `usage/quota/list` 快照（60 秒 TTL 缓存，支持下拉强制刷新）
  - 空状态引导用户在主机上运行 `solo-usage init`
- **Workspace Screen**：多标签工作区管理
  - Web 桌面标签过多时可水平滚动。布局为主内容预留 520 px，空间不足时文件浏览器改用浮层，保留用户设置的宽度。非移动 Web 的 Diff 面板实测宽度达到 640 px 才可左右对照。
  - Agent 可见性控制
  - 批量关闭
  - Draft Agent 配置
  - Git 操作集成
- **Agent Screen**：Agent 交互界面
  - 流式消息渲染
  - 完成卡片提供回复摘要、**Review changes**（非 Git 目录为 **Review files**）和 **Continue**。工作区可能包含用户自己的修改，**Tests unverified** 表示应用没有独立核验测试结果。
  - 附件管理
  - 代码插入
- **Projects Screen**：项目管理
- **Sessions Screen**：会话历史
- **Settings Screen**：设置管理
  - Tmux Agents 设置区（`tmux-agents-section.tsx`）
  - Providers / Keyboard Shortcuts 设置区
- **Markdown 公式与图形** 移动端优先加载可见区域。点击公式、工作区 SVG、Mermaid 或 PlantUML 图表可全屏查看，支持双指缩放、双击和拖动。长按公式可复制 LaTeX，超宽的块级公式可以横向滚动。无法渲染的公式会显示原文。[真机验收步骤](../verification/markdown-preview.md)
- **Mermaid Preview**：Markdown 文件面板内嵌 Mermaid 图表实时渲染
- **PlantUML Preview**：Markdown 文件面板内嵌 `plantuml` / `puml` 图表渲染，由本机 daemon 调用本地 PlantUML（CLI 或自建兼容服务）生成 SVG，源码不出本机；支持浅色/深色主题与全屏缩放查看
- **SVG Preview**：SVG 文件预览，支持 Web 和移动端（WebView 渲染）
- **ANSI Text Renderer**：ANSI 转义序列渲染组件，用于终端内容和状态栏
- **Error Boundary**：React 错误边界，包裹 TmuxDashboard 和 TmuxPaneScreen

#### 7.2 连接管理
- **Host 管理**：添加/编辑/删除主机
- **Host 页面**（`app/src/screens/settings/host-page.tsx`，路由 `/settings/hosts/<id>`）：
  - Operations 设置区（`operations-section.tsx`）：Restart daemon、Daemon 版本切换（version picker）、Inject Solo tools
- **连接方式**：直接连接、Relay 连接、QR 码配对
- **连接恢复**。欢迎页显示已保存主机的状态与上次在线时间，可重试、切换或进入主机设置。恢复时只复用属于所选主机的上次路径。

#### 7.3 输入系统
- **Composer**：多模态输入（文本、附件）
- **Command Center**。Web 按 **Cmd/Ctrl + K** 查找跨主机待审批代理、已打开的标签、项目工作区和 tmux 会话，支持回到上一个位置。输入法组词期间避免用回车误选结果。
- **附件管理**：附件预览、轻量查看

### 8. CLI 工具

#### 8.1 Daemon 管理
- `solo daemon start`：启动 daemon
- `solo daemon stop`：停止 daemon
- `solo daemon restart`：重启 daemon
- `solo daemon pair`：配对（生成链接和 QR 码）

#### 8.2 Agent 管理
- `solo agent run`：运行 Agent
- `solo agent ls`：列出 Agent
- `solo agent attach`：附加到 Agent
- `solo agent stop`：停止 Agent
- `solo agent delete`：删除 Agent
- `solo agent logs`：查看日志
- `solo agent wait`：等待 Agent 完成
- `solo agent send`：发送消息
- `solo agent mode`：切换模式

#### 8.3 Provider 管理
- `solo provider ls`：列出 Provider
- `solo provider models`：查看模型列表

### 9. 用量追踪系统 (Usage)

跨平台追踪 AI 编码套餐的用量、配额与额度余额。由独立的 `solo-usage` CLI 与 daemon 内的共享 `usage` 模块共同实现，应用通过 RPC 消费缓存快照。

#### 9.1 solo-usage CLI
- `solo-usage init`：生成初始 `~/.solo/usage.json`（权限 `0600`）；`--print` 打印模板到 stdout，`--force` 覆盖已有文件
- `solo-usage fetch`：并发拉取所有已启用提供商的用量；`--provider` 按名称过滤，`--json` 输出 JSON
- `solo-usage providers`：列出已注册的提供商
- 表格输出列：`PROVIDER  QUOTA  USED%  USED/LIMIT  RESETS IN`

#### 9.2 提供商
| 提供商 | 认证 | 说明 |
|--------|------|------|
| `codex` | 本机 Codex CLI 的 ChatGPT 登录态 | 启用后展示套餐、各时间窗口已用和剩余百分比，以及可用的重置时间。只读查询，无需 API key |
| `kimi` | API key | 周用量、各窗口限额、并发上限；会员等级 → Plan |
| `deepseek` | API key | 报告剩余余额（非用量/上限） |
| `qoder` | 本机 CLI、组织 API key 或个人 Cookie | `extra.auth=qodercli` 通过官方 SDK 读取个人套餐及加量包，需要在主机安装 Node.js 和 SDK。组织模式使用 Teams OpenAPI |
| `xiaomimimo` | Token Plan 密钥、MiMo Code 或旧版 Cookie | `extra.auth=mimocode` 复用本机小米密钥，也可直接配置 `tp-` 密钥。中国区官方接口提供用量、总额和计费周期 |

#### 9.3 配置与占位符
- 配置文件 `~/.solo/usage.json`，每个提供商条目含 `enabled` / `apiKey` / `endpoint` / `extra`
- `${VAR}` — 环境变量占位符；`${file:/path}` — 文件内容占位符（支持 `~`），用于轮换会话 cookie，覆盖文件即可刷新，无需改配置或重启
- 详见 [`docs/configuration.md`](../configuration.md#usagejson--usagequota-providers)

#### 9.4 Daemon 集成与应用
- daemon 复用 `usage` 模块的 `config` / `provider` 包，注册 `usage/quota/list` RPC
- 进程级缓存：60 秒 TTL，`singleflight` 合并并发刷新，15 秒拉取超时；缺少配置或无启用提供商不报错（返回空快照集）
- app-bridge `UsageRpc.usageQuotaList`（20 秒超时）；应用 Usage 仪表板（react-query，30 秒 staleTime，支持下拉强制刷新）

### 10. 测试覆盖

本轮覆盖范围见 [2026-12-25 验证记录](../verification/reports/web-android-2026-12-25.md)。以下保留此前的全仓统计，便于按日期比较。

#### 10.1 测试规模（2026-09-23 统计）
- **App 单元测试**：**284** 个测试文件，**2,124** 个测试用例（Vitest），已接入 CI（含 tmux dashboard、pane screen、status line、ANSI renderer、SVG preview、loop CRUD 等新增测试）
- **App browser 测试**：1 个文件（Chromium via Playwright），未接入 CI
- **App-bridge 测试**：**23** 个文件，**199 个测试用例**（Vitest），已接入 CI
- **Daemon 测试文件**：**175** 个（Go），已接入 CI
- **Relay-go 测试文件**：**8** 个（Go），已接入 CI
- **Protocol 测试文件**：**13** 个（Go），已接入 CI
- **CLI 测试文件**：**14** 个（Go），已接入 CI
- **E2E 测试**：**44** 个 `.spec.ts`（Playwright，`app/e2e/`），**nightly 运行**（含 loop-crud、tmux-close-session、SVG preview 等 E2E）
- **Maestro 移动端**：~21 个 YAML flow（`app/maestro/`），ad-hoc / 未接入 CI

#### 10.2 关键测试域
- Agent：dispatcher、coalescer、reasoning/window、duplicate 检测
- Server：grace integration、reconnect、race 条件
- Relay：client、E2EE、control channel
- Terminal：output race、coalescer
- Workspace：registry、config、project

### 11. 基础设施

#### 11.1 构建系统
- **Makefile**：多目标构建（daemon、relay、cli、usage、supervisor、app）；`make darwin` 输出 solo、solo-relay、solo-cli、solo-usage、solo-supervisor
- **Go Workspace**：cli、daemon、protocol、relay-go、supervisor、usage
- **npm Workspace**：app、app-bridge、packages/highlight

#### 11.2 CI/CD
- **GitHub Actions `ci.yml`**：
  - `go` job（matrix: protocol/cli/daemon/relay-go/supervisor/usage）：build + `go test -short -race -coverprofile` + golangci-lint v2.10 + Codecov upload
  - `js` job：lint（app/app-bridge/highlight）+ typecheck（强制，0 errors）+ test（highlight/app/app-bridge）+ Codecov upload
- **GitHub Actions `e2e-nightly.yml`**：每天 02:00 UTC 自动运行 Playwright E2E，失败保留 trace/screenshot/video 7 天
- **Codecov**：`codecov.yml` 配置 flags（js / go-*）+ informational mode，需 `CODECOV_TOKEN` Secret
- **golangci-lint**：v2.10，`.golangci.yml` 配置 formatters 和 revive 规则
- **ESLint**：app（expo lint）、app-bridge、highlight 分别配置

#### 11.3 监控
- **Prometheus 指标**：sessions、connections、messages
- **日志系统**：slog（Go）、结构化日志

#### 11.4 Daemon Supervision
- **solo-supervisor 看门狗**：spawn/respawn daemon，退出码契约（42=重启 / 0=干净停止 / 其他=崩溃退避+熔断），crash-breaker fallback 拉黑失败构建并重写 `~/.solo/versions/current` 指针；详见 [`docs/architecture/daemon-supervision.md`](../architecture/daemon-supervision.md)

### 12. App 导航结构

App 使用 **Expo Router** 文件系统路由：

```
app/
├── _layout.tsx              # Root layout (Provider, sidebar, command center)
├── index.tsx                # Entry point (startup bootstrapping)
├── dashboard.tsx            # 全局 Inbox
├── tmux-dashboard.tsx       # Tmux Dashboard
├── tmux-pane.tsx            # Tmux Pane (全屏, native 渲染)
├── tmux-pane-xterm.tsx      # Tmux Pane (全屏, xterm 渲染)
├── ideas.tsx                # 主机 Idea 收集箱
├── tasks.tsx                # 跨主机任务总览
├── schedules.tsx            # 旧链接跳转到 Tasks
├── usage.tsx                # 用量/配额仪表板入口
├── pair-scan.tsx            # QR 码配对
├── welcome.tsx              # 欢迎页
├── settings/
│   ├── index.tsx            # 设置首页
│   ├── [section].tsx        # 设置分类页
│   ├── hosts/[serverId].tsx # Host 详情
│   └── projects/            # 项目管理 (index.tsx / [projectKey].tsx)
└── h/[serverId]/
    ├── index.tsx                 # 主机首页
    ├── dashboard.tsx             # 默认按当前主机筛选的 Inbox
    ├── new.tsx                   # 新建 Workspace
    ├── open-project.tsx          # 打开项目
    ├── workspace/[workspaceId]/  # Workspace 主页 (_layout.tsx / index.tsx)
    ├── agent/[agentId].tsx       # Agent 详情
    ├── sessions.tsx              # 会话列表
    ├── tasks.tsx                 # 当前主机的任务总览
    ├── schedules.tsx             # 原有日程列表
    ├── schedules/create.tsx      # 主机调度创建入口
    ├── schedules/[scheduleId].tsx # 调度详情
    ├── loops.tsx                 # Loop 列表
    ├── loops/create.tsx          # 创建 Loop
    ├── loops/[loopId].tsx        # Loop 详情
    ├── loops/[loopId]/instances/[instanceId].tsx # Loop 实例详情
    ├── settings.tsx              # 主机设置
    ├── tmux-dashboard.tsx        # 主机 Tmux Dashboard
    └── usage.tsx                 # 主机用量/配额仪表板
```

### 13. App 核心组件目录

#### Agent 组件
| 组件 | 文件 | 功能 |
|------|------|------|
| Agent List | `agent-list.tsx` | Agent 列表 |
| Agent Status Bar | `agent-status-bar.tsx` | 底部状态栏 |
| Agent Stream View | `agent-stream-view.tsx` | 实时流式输出 |
| Model Selector | `combined-model-selector.tsx` | AI 模型选择 |

#### 输入组件
| 组件 | 文件 | 功能 |
|------|------|------|
| Composer | `composer.tsx` | 多模态输入框 |
| Attachment Pill | `attachment-pill.tsx` | 附件标签 |
| Attachment Lightbox | `attachment-lightbox.tsx` | 附件预览 |

#### 导航与布局
| 组件 | 文件 | 功能 |
|------|------|------|
| Left Sidebar | `left-sidebar.tsx` | 主导航侧边栏 |
| Command Center | `command-center.tsx` | 跨主机命令面板 (Cmd/Ctrl + K) |
| WorkbenchNav | `workbench-nav.tsx` | 紧凑布局下的主机导航 |
| MarkdownFileActions | `markdown-file-actions.tsx` | 草稿、文本引用和 tmux 启动入口 |
| WorkspaceChoices / SchedulePreview | `automation-context.tsx` | 工作区快捷选择和执行预览 |

#### 预览与终端
| 组件 | 文件 | 功能 |
|------|------|------|
| Mermaid Preview | `mermaid-preview.tsx` | Mermaid 图表渲染 |
| PlantUML Preview | `plantuml-preview.tsx` / `plantuml-render.ts` | PlantUML 图表渲染（daemon 本机渲染 + SVG 缓存） |
| Diagram Lightbox | `diagram-lightbox.tsx` | 图表全屏缩放查看（手势缩放/平移/双击） |
| SVG Preview | `svg-preview.tsx` | SVG 文件预览 |
| ANSI Text Renderer | `ansi-text-renderer.tsx` / `ansi-text-line.tsx` | ANSI 转义序列渲染 |
| Terminal Themes | `styles/terminal-themes.ts` | 5 个终端主题预设（`system` / `dark` / `light` / `bash` / `auto`） |
| Schedule Create/Edit Modal | `schedule-create-modal.tsx` / `schedule-edit-modal.tsx` | 调度任务创建/编辑 |
| Error Boundary | `error-boundary.tsx` | React 错误边界 |

#### UI 基础组件
Button, Dropdown Menu, Combobox, Tooltip, Shortcut, Segmented Control, Context Menu, Isolated Bottom Sheet

### 14. App Hooks / Context / Stores

#### Contexts
| Context | 功能 |
|---------|------|
| SessionContext | 会话状态管理 |
| ToastContext | Toast 通知 |

#### Hooks
| Hook | 功能 |
|------|------|
| useAggregatedAgents | 聚合所有 Agent 状态 |
| useAggregatedTmuxAgents | 聚合 tmux agent 发现 |
| useTmuxCapturePane | 窗格内容轮询及变更事件触发的刷新 |
| useTmuxPaneInput | 发送前核对窗格，处理发送回执和结果未知状态 |
| useTmuxNewSession | 创建新 tmux 会话 |
| useTmuxStatusLines | 聚合多主机状态栏 |
| useTasks / useIdeas | 跨主机摘要与 Idea 编辑、排期、历史 |
| useSchedule* | 原有日程查询、创建、编辑 |
| useSettings | App 设置 |

#### Stores (Zustand)
| Store | 功能 |
|-------|------|
| SessionStore | 会话状态 |
| PanelStore | 面板状态 |
| WorkspaceTabsStore | Workspace 标签状态 |
| TmuxAgentStore | 当前窗格与启动时预填的文本 |
| TmuxRecoveryStore | 窗格标识、未发送草稿、文本窗格阅读位置及未确认的发送状态 |
| usePermissionTarget | 通知对应的主机、代理和审批请求标识 |
| TmuxKeybarStore | 按键栏展开状态（AsyncStorage 持久化） |
| ScheduleAssistantStore | 日程助手面板状态 |

## 缺失功能（与 Paseo 对比）

### 已实现（此前标记为缺失）
1. **GitHub 集成**：PR 状态查看、Git diff、分支切换、Workspace git actions
2. **MCP 服务器**：Daemon 端完整实现，App 端设置页面有 "Automatically inject Solo MCP tools" 开关
3. **Tmux Dashboard**：完整的 tmux 代理检测、窗格内容捕获、终端主题、ANSI 渲染、新建会话、命令历史（支持删除）、非代理窗格显示、会话关闭（kill-session）
4. **SVG Preview**：Web 和移动端 SVG 文件预览
5. **Loop**：迭代工作流 CRUD（创建、查看、更新、运行、停止、删除），App UI + CLI 全覆盖

### 高优先级缺失
1. **Chat 系统**：多 Agent 协作场景
2. **Voice/Speech**：TTS/STT、Dictation、Voice Runtime（**已显式移除**）
3. **更多 Provider**：Cursor-Agent、Generic ACP、ACP Agent

### 中优先级缺失
4. **Tasks 系统**：执行顺序管理
5. **Workspace 归档**：归档管理

## 技术栈

### 后端
- **语言**：Go 1.26.12
- **WebSocket**：gorilla/websocket
- **PTY**：creack/pty
- **加密**：E2EE（X25519 + XSalsa20-Poly1305）
- **配置**：环境变量 + JSON 配置文件 + TOML (Kimi 模型读取)
- **日志**：slog

### 前端
- **框架**：React Native / Expo
- **语言**：TypeScript
- **状态管理**：React Context + Hooks
- **测试**：Vitest
- **样式**：Unistyles

### 部署
- **Relay**：Go 二进制 / Docker
- **App**：iOS / Android / Web
- **配置**：systemd / Cloudflare Workers

## 总结

Solo 是一个功能完整的 AI 开发助手平台，核心功能包括：

1. **AI Agent 管理**：多 Provider、流式事件、生命周期管理
2. **实时会话**：WebSocket、多 socket、断线重连
3. **工作区集成**：Git、终端、文件操作
4. **跨平台客户端**：iOS/Android/Web 统一体验
5. **安全中继**：E2EE 加密、CORS 保护
6. **生产就绪**：测试覆盖、监控、CI/CD

当前完成度约 **85-90%**，主要差距在 Chat 系统（多 Agent 协作）、Cursor-Agent / ACP Provider 支持。
