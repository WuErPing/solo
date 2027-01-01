# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### 0.30.0 · Performance checks

- Track first Home load and reload, browser click and key latency, xterm writes and missed patches in the isolated performance run. Check burst notifications on a delayed connection and enforce a 1 KiB rolling patch budget in CI.
- Enable optional timing gates with `SOLO_PERF_STRICT=1`. Normal sessions retain no performance samples.

### 0.29.0 · Startup, Home and Usage

- Read settings and saved hosts together. Give the last host first access to connection probes and stagger attempts across hosts.
- Load the offline Home summary independently of Ideas drafts. Share short-lived summaries across clients and refresh Home on task changes.
- Virtualize multi-host Usage and pause schedule updates and clocks for offscreen groups. Keep single-host drag ordering.

### 0.28.0 · Live panes and history

- Read older pages separately from the 200-line live window. Verify overlap, dimensions and pane identity before joining pages.
- Adapt capture timing to request latency, prioritize input and revalidate the current pane on reconnect. Set `SOLO_TMUX_CONTROL=1` on the daemon to opt in to read-only tmux control clients and faster activity notifications.

### 0.27.0 · Terminal rendering

- Start the verified first capture when opening a dashboard pane. Load earlier rows at the top of the console and release the larger range at the live edge.
- Use WebGL for narrow Android terminal WebViews when available, with a DOM fallback.
- Pass row patches to the WebView, reuse measured wraps and append rolling output without clearing the terminal. Combine pending paints and recover from a missing base with a complete frame.

### 0.26.0 · Home and Usage

- Home loads task counts and alerts after the first paint. The last summary stays available offline independently of the full task list.
- Usage restores recent, unexpired readings while refreshing. Refresh one provider on supported hosts. Background work is bounded across hosts.
- Release the terminal WebView after a minute in the background. Stop idle tmux watcher polling when no recent readers remain.

### 0.25.0 · Terminal updates

- Send only changed rows for large captures on compatible hosts. A missing base or a change in pane identity or width forces a fresh snapshot.
- Hold the reading position while loading older output. Resume the short live window and verify the prompt before enabling input. Combine refreshes during typing.

### 0.24.0 · Tmux responsiveness

- Verify and display the selected pane in a single request. Older hosts keep the previous verification flow.
- Share dashboard scans, batch pane and visible status reads, and avoid repeatedly writing unchanged command history.

### Tmux console

- Separated direct keystrokes from draft editing, reading and refresh controls. Added Chinese labels and an explicit way back from the text reader.
- Fullscreen Codex supports shared paging at the edges. The console only offers earlier tmux output when more history is available.
- Reduced repeated terminal snapshot transfers during typing and reused unchanged wrapped rows when output updates.

### 0.23.0 · Usage and scheduling

- See the host's provider concurrency, waiting tasks, daily run limits and cooldowns alongside quota readings. Open the matching tasks on that host and clear the provider filter in place. Quota cards load independently of the scheduler.
- Fixed a missing query context when opening the scheduling sheet from Ideas on narrow screens.
- Restored vertical touch scrolling in the Tmux console across all width modes and horizontal panning in original-width mode.
- Fit mode now displays the full height of the terminal, including the latest output on narrow screens.
- Preserved the horizontal scroll position when a rapid resize temporarily fits the entire Tmux pane.

### 0.22.0 · Task review

- Review a finished run from Execution history. Idea verification is matched to that run and shows the recorded feedback. A device-local review mark can be undone and never changes the host verdict.

### 0.21.0 · Home

- Open pending approvals, failed sessions, new replies and task alerts from Home. A task link opens just that host, source and task with execution history expanded. Disconnected hosts show saved results.

## [0.20.0] - 2026-12-30

> **Before upgrading a host**, pause new tasks, let active runs finish, stop the supervisor and daemon, and make an offline copy of the Solo home directory (default `~/.solo`). On first start, the daemon migrates JSON snapshots or a v1 database to `tasks.db` v2. Older services cannot read the new state. Keep the backup for rollback. See [task storage and recovery](docs/product/task-storage.md#升级前准备).

### Added

- **Home and Agent Center** — Switch between paired hosts and reopen the last workspace. [Agent Center](docs/product/agent-center.md) and `solo-cli agent discover` list local agents and their access modes. Open a managed session or a verified tmux pane, or resume an eligible recently exited session.
- **Workspace previews** — Read HTML files and local development pages with search, zoom presets, a page overview and phone, tablet or desktop widths. Rotate the reader independently. Add selected text, a reviewed screenshot or console errors to a chat draft.
- **Reading history** — Restore file positions and zoom across launches. During a disconnect, keep reading the current HTML page or reopen a recent script-disabled snapshot from memory.
- **Tasks** — Monitor automated work across hosts. Queue a task directly or from Ideas, run it now or on a timer, and optionally verify it with a command or a fresh agent. Existing schedules and loop histories remain accessible.
- **Task recovery** — The [host scheduler](docs/product/task-scheduler.md) tracks background work after the client disconnects. On restart it checks saved progress and verification results before deciding whether to continue, retry or request review. Hosts can run preflight checks, enforce concurrency limits and [delegate eligible tasks to a standby host](docs/product/standby.md).
- **Ideas** — Save edits offline on Android and sync on reconnect. **Run once** opens an interactive agent session that you can revisit from the run history. Edit [scheduled ideas](docs/product/ideas.md) without losing their schedules or history. Solo can check Kimi and Codex quotas before starting work.
- **Idea run history** — See elapsed time, errors and retained output for each attempt. Reports use the same agent turn. A missing result is explicit, including on older runs.
- **Usage** — Check Codex quota windows and Qoder credits using existing CLI logins. View Xiaomi Token Plan quotas and compare used and remaining percentages.
- **Host reconnection** — Retry immediately after a disconnect or network change. Brief interruptions stay quiet. Show the offline warning only after 15 seconds and three failed checks.
- **Web and Android** — Inbox groups agents by attention state across hosts or on one host. Compact screens link Projects, Inbox, Recent and Tmux. The web command center finds pending approvals, open tabs, projects and tmux sessions.
- **App** — Markdown previews offer an editable draft or a reviewed tmux launch. On Android, copy a passage from the file to quote it in a chat draft. Completed turns link to workspace changes or files and flag unverified tests.
- **Android and daemon** — Separate approval, error and completion channels, a local test alert and opt-in completion previews per device. Reconnect each updated host to apply the preference.

### Changed

- **Previews** — The host watches local file dependencies. Compatible CSS edits update in place. Older hosts with preview support use periodic checks. Image and SVG limits bound the cost of large reports.
- **Markdown** — Follow relative workspace links and filter passages. Native previews render formulas and complex SVGs asynchronously, and keep long documents scrollable while figures load.
- **Tmux** — Filter panes, reuse host-specific commands and page through Pi transcripts. Pane refreshes preserve reading position and leave the terminal mounted.
- **Web and Android** — Updated to Expo 58, React Native 0.88 and React 19.3. Mermaid previews use the same version on both platforms. Native formulas use MathJax 4 and local TeX fonts. Updated KaTeX, Markdown parsing and syntax highlighting.
- **Development** — The six Go modules and CI use Go 1.26.12. Updated Zod, Vitest, Playwright, ESLint and the workspace tooling.

- **Kimi scheduling** — Ideas and new scheduled agents prefer Kimi Code ACP. Queued Ideas use the host's model and thinking settings with Ask When Needed permissions. A blocked or interrupted turn ends without a second submission to the legacy CLI.

- **Web and Android** — Inbox loads 30 rows at a time. Ideas renders visible rows on demand. Tasks and usage keep the last successful result during refresh and offer a retry after failure. Recent now has a visible archive action with confirmation.
- **Projects and settings** — Keep edits on the selected host across a disconnect. Protect form input while saving, and ignore results from a dismissed picker.

- **App** — Saved hosts offer retry and switching. Desktop tabs scroll, the explorer can overlay narrow workspaces and split diffs depend on the measured pane width.
- **App** — Schedule and Loop forms offer recent workspaces and a summary before submission. Schedules preview up to three local run times. Loops expose the permission mode and require confirmation before delegating unattended access to the host.
- **App and daemon** — Approval links target the host, agent and request when available. The app waits for confirmation and can check unresolved requests. The daemon serializes competing replies to the same request.

### Fixed

- **Mobile previews** — Horizontal drags stay inside wide HTML pages at both edges. Full screen and reader rotation keep the same page. Search brings off-screen matches into view, including inside scrollable tables. Renderer failures trigger at most two automatic retries.
- **Message delivery** — Reconcile outgoing messages with host receipts after reconnect, prevent duplicate submissions and preserve interrupted drafts.
- **Usage and connectivity** — Refresh quotas with the reconnected client and retain cached results while offline. Relay connections can use a fallback address while retaining TLS hostname checks.
- **Web connections** — Browser tabs now use independent connection IDs so that opening a second page no longer disconnects the first. A reconnect within the same page keeps its ID.
- **Agents and workspaces** — Subscribe before the first turn, acknowledge creation after accepting its message, and report archive failures. Batch close keeps history and leaves unconfirmed tabs open. Slow model discovery no longer blocks initial project navigation.
- **Automation and tmux** — Prevent duplicate submissions and delayed writes after reconnect. Verify the live pane before closing a session and stop polling completed Loop runs. See the [route review](docs/verification/reports/web-android-2026-12-26.md).

- **Tmux** — Restore unsent drafts by pane identity, check the live target before sending and require manual review after a lost delivery receipt.
- **Automation** — Preserve Loop draft fields across layout changes, keep template and run IDs distinct, and handle fractional UTC offsets and weekday rollover for schedule presets.

## [0.19.0] - 2026-11-18

### Added

- **App**: launch coding agents in tmux from the markdown preview — a "New tmux" button opens an agent picker (history-first, supplemented with built-in/custom agent names), starts the selected CLI at the workspace root, passes the file as the initial prompt for claude/codex, and auto-navigates to the tmux pane screen
- **App**: prefill the tmux pane command input with the previewed file path after a New tmux launch
- **App**: schedules create route matching loops, with creation entries navigating to it
- **App**: direct agent creation and recent project paths in the project picker

### Fixed

- **App-bridge**: accept omitted `error`/`archivedAt` fields in `remove_project_response` and `archive_workspace_response`, fixing client validation timeouts on successful remove/archive RPCs
- **Daemon, App, App-bridge**: restore Kimi timeline loading and tame tmux polling
- **App, Daemon**: permission resolution flow and markdown preview stability
- **App**: open agent selection before model selection on mobile; recover the file explorer from stale directories
- **Daemon**: discover Pi models from the Pi CLI; read Kimi Code model configuration
- **App, Daemon**: harden loop and schedule creation forms

## [0.18.0] - 2026-10-28

### Added

- **App**: PlantUML diagrams in the markdown file preview (`plantuml` / `puml` fences) — rendered on the daemon host through a locally installed `plantuml` CLI or a locally configured PlantUML-compatible server, so diagram source never leaves the machine; theme-aware dark rendering and the same tap-to-expand pinch/pan/double-tap fullscreen viewer as mermaid
- **App**: failed diagram renders retry automatically when the host reconnects, instead of staying on the error state until the file is reopened
- **Daemon**: PlantUML renderer with an optional `plantuml` config block (`command`, `serverUrl`, `timeoutSeconds`), `PATH` auto-detection, a daemon-wide LRU cache with request coalescing, and dark skinparam injection
- **App-bridge**: `plantuml.render` session RPC

### Fixed

- **App**: the fullscreen diagram viewer paints diagrams on the app canvas color, fixing dark-on-black labels that were unreadable in light theme (affects mermaid and PlantUML)

## [0.17.0] - 2026-10-23

### Added

- **App**: tap-to-expand fullscreen viewer for mermaid diagrams in markdown preview — pinch, pan and double-tap zoom on a vector SVG lightbox (fetched on demand when the cache holds only the rasterized PNG), contain-fit with focal anchoring and clamped panning
- **App**: select-mode toggle in the markdown file preview (native only) for platform text selection at paragraph/heading/cell/code-block granularity

### Changed

- **App**: markdown file preview renders as memoized chunks with progressive mount instead of one monolithic `<Markdown>`; per-diagram mermaid WebViews replaced by a shared hidden render service (inlined offline bundle, serialized render queue, PNG rasterization with SvgXml fallback, process-wide LRU cache)

### Fixed

- **App**: true LRU eviction for the math SVG cache (no more clear-on-overflow storms)

## [0.16.0] - 2026-10-12

### Added

- **App**: web sign-in via QR code — the web welcome screen shows a one-time pairing QR; an already-paired mobile app scans it, reviews the fingerprint and warning, and approves, delivering the daemon connection offer to the browser tab through an end-to-end-encrypted one-shot relay channel (`pair-web`). No daemon or relay changes required
- **Relay**: optional JSON-lines access log (`ACCESS_LOG_PATH`) emitting `http_req` / `ws_open` / `ws_close` events with status, cost, session duration and relayed-frame counts; disabled by default
- **Ops**: `deploy/logstats/` — GoAccess + DuckDB log analytics toolkit (setup/report scripts, logrotate config, sample queries) and a fail2ban jail template; nginx config gains a basic-auth `/stats/` location for the report

## [0.15.0] - 2026-09-21

### Added

- **App**: LaTeX math rendering in markdown file preview — `$$…$$` display formulas typeset by MathJax (tex-svg) and drawn with react-native-svg, no WebView involved
- **App**: inline `$…$` math (e.g. `$y_{true}$`) renders inside paragraphs, tables, and headings, flowing and wrapping with the surrounding text
- **App**: bundled KaTeX stylesheet + fonts (`katex-assets.ts`, generated from the npm package) so the web math renderer works fully offline — `npm run generate:katex-assets` regenerates after a katex upgrade

### Fixed

- **App**: Android math formulas no longer flicker in markdown preview — the per-formula WebView (async height measurement, surface blanking while scrolling, remote stylesheet pop-in) is replaced by synchronous native SVG views
- **App**: display formulas scale down to fit the pane width instead of overflowing
- **App**: inline math sits on the text baseline (MathJax `vertical-align` applied); un-typesettable TeX degrades to raw source instead of an error box
- **App**: markdown images render without a React 19 `key`-spreading console error

### Changed

- **App**: mermaid preview loads a static shell document once and re-renders incrementally via `injectJavaScript` — editing a diagram no longer reloads the page or re-fetches the CDN bundle

## [0.14.0] - 2026-09-19

### Added

- **App**: tmux key bar agent command shortcuts, Tab promotion, and slash menu linkage

## [0.13.0] - 2026-09-09

### Added

- **App**: restore the exact last route on startup instead of the last-visited workspace
- **Supervisor**: spawn-loop health persisted to `supervisor-state.json` and relayed via `list_daemon_versions`; host page shows supervisor state (host trace card, version snapshots) so unreachable hosts explain themselves

### Fixed

- **Relay**: stale control/data socket close no longer clears the live replacement registration — orphaned control sockets kept answering ping/pong while client connect events were silently dropped, leaving mobile clients in a 10s connect/timeout loop (relay-go-v2, deployed)
- **App**: tmux pane key bar primary row is horizontally scrollable, keeping right-side keys (history, expand) reachable on narrow screens
- **App**: restore react-native-unistyles and expo-router patch-package patches so CI clean installs build again

## [0.12.0] - 2026-08-21

### Added

- **Supervisor**: new `solo-supervisor` watchdog process keeps the daemon alive; exit-code restart contract (42 = restart, 0 = clean stop) with crash backoff and breaker (ADR-003)
- **Daemon**: restart/shutdown the daemon from the app host page (Operations section), over direct WS and relay; refuses with `NOT_SUPERVISED` when not supervised
- **Daemon version switching**: pick any recent build from `~/.solo/versions/` on the host page and restart onto it; the supervisor re-resolves the `current` pointer on every spawn (ADR-004)
- **Supervisor**: crash-breaker fallback — a build that won't start is blacklisted and the newest working version is spawned instead (pointer rewritten), so a bad build no longer takes the host offline (ADR-005)
- **App**: version picker dropdown on the host page Operations section with reconnect wait
- **tmux**: input history store with frequency-ranked suggestions and continue button on the pane screen
- **Daemon**: branch suggestions and GitHub issue/PR search RPCs
- **Usage**: reset-window elapsed percentage on usage cards
- **App**: Task Groups prototype screens (Beta)

### Fixed

- **Daemon**: `rpc_error` replies for unknown/unhandled message types now carry the caller's `requestId`, so newer clients talking to older daemons fail fast instead of timing out
- **Daemon**: close-time deadlock between `WSServer.Close` and grace expiry
- **Codex**: use `exec resume` with `--json` and positional prompt for session resume (codex-cli 0.146)
- **Usage**: xiaomimimo quota treats quota as the whole billing period, not monthly

### Changed

- **Agent**: `EventPump` emits typed envelope events; `AgentStreamEvent` moved into the base package
- **Make**: `make restart` runs the supervised daemon and publishes the build into `~/.solo/versions/`

## [0.11.0] - 2026-07-29

### Added

- **Daemon**: server-level `TmuxPaneWatcher` polls tmux pane activity (~500ms) and broadcasts a `tmux/pane_changed` push notification when a pane's `window_activity` advances
- **Protocol**: `TmuxPaneChangedNotification` server-push message (`tmux/pane_changed`, no requestId)
- **App-bridge**: `TmuxPaneChangedNotificationSchema` added to the session outbound discriminated union
- **App**: `useTmuxCapturePane` subscribes to `tmux/pane_changed` and refetches the active pane immediately instead of waiting for the next poll tick
- **App**: `diffSnapshots` line-level snapshot diff for the terminal emulator

### Changed

- **App**: terminal emulator repaints only changed lines (minimal ANSI patch) when under the 80% change threshold, falling back to a full in-place rewrite otherwise

## [0.10.1] - 2026-07-23

### Changed

- **Docs**: sync all READMEs and docs/ with current codebase state (Expo 57, RN 0.86, Loop Templates, LLM client, Schedule Assistant, deploy/ configs, MIT license)
- **Docs**: replace app/README.md Expo boilerplate with Solo-specific content
- **Docs**: fix broken link in analysis/README.md, correct deployment.md contradiction about tracked deploy/ files

## [0.10.0] - 2026-07-07

### Added

- **Loop**: template/instance model with `templateID` grouping, template list/get/delete RPCs, and log file separation
- **Loop**: shared `AgentTemplate` for loop and schedule agents with verify feedback loop
- **Loop**: default worker to provider's most autonomous mode
- **App**: template hooks, instance detail screen, and template-grouped loop list
- **App**: loop logs view and re-run action on detail screen
- **App**: permission-mode picker on loop create screen
- **App**: derive workspace slug from prompt, PR title, or project name
- **Schedule**: provider schedule target with auto-close for spawned agents
- **Settings**: LLM provider configuration backend and UI with custom provider support
- **Daemon**: shared HTTP clients with bounded timeouts to prevent goroutine leaks
- **Daemon**: shared structured logger with error logging for swallowed handler errors
- **Protocol**: `LoopTemplateSummary` type and template RPC message types

### Fixed

- **Daemon**: use bounded HTTP clients in push/opencode to prevent goroutine leaks
- **Daemon**: implement worktree archive request with persistent removal
- **Daemon**: correct DeleteWorktree safety check and repo-root resolution
- **App-bridge**: accept omitempty loop fields to prevent dropped responses
- **App-bridge**: tolerate malformed schedule targets in list responses
- **App-bridge**: harden schema-first infrastructure
- **App**: show schedule query errors with optimistic cache update on create
- **App**: remove duplicate plus from New Loop button

### Changed

- **Daemon**: extract shared streamevents builder across providers
- **Daemon**: build schedule agents from shared `AgentTemplate`
- **App**: remove existing-agent tab from schedule modals
- **App**: rename sidebar labels "Dashboard" → "Agents", "Tmux Dashboard" → "Tmux"
- **Settings**: present provider form in `AdaptiveModalSheet`

## [0.9.0] - 2026-06-24

### Added

- **Protocol**: Go-to-TypeScript Zod codegen (`genzod`) with CI enforcement against hand-written schema duplication
- **Daemon**: `TimelineMaxRowsPerAgent` configuration (default 10000) with FIFO eviction
- **Daemon**: `timeline_rows_total` and `timeline_rows_dropped_total` metrics

### Fixed

- **App-bridge**: send correct protocol version in hello message
- **Daemon**: propagate `persistTurn` errors to `Flush`/`Close` and log failures
- **Daemon**: enforce per-agent timeline row limit with FIFO eviction

### Changed

- **App-bridge**: migrate `WorkspaceDescriptor` and 9 other schemas to genzod-generated Zod schemas
- **App-bridge**: split `agent-rpc` and `chat-rpc` into per-domain RPC modules
- **App**: split `session-context` into domain modules
- **App**: tighten `WorkspaceDescriptor` fields to typed unions (`ProjectKind`, `WorkspaceKind`, `WorkspaceStatus`)
- **Agent**: split provider implementations into sub-packages
- **Daemon**: split tmux logic into focused files

## [0.8.0] - 2026-06-22

### Added

- **Schedule**: working directory (`cwd`) field on schedule create/edit/run paths
- **Schedule**: Playwright E2E test covering schedule creation flow
- **Sidebar**: color sidebar icons and align project badge colors
- **Sidebar**: loop and schedule count badges on project rows
- **Loop**: support editing all fields from the detail page
- **Agent**: Codex provider support
- **Protocol**: WebSocket protocol version 2 with `cwd` field on schedule messages

### Fixed

- **Schedule**: resolve app-bridge schema mismatch so schedules save and load when `cwd` is omitted
- **Schedule**: dashboard subscribes to per-host runtime snapshots so schedules appear for connected hosts

## [0.7.0] - 2026-06-20

### Added

- **Tmux pane**: render the full native-width pane content with a scale-to-fit mode and an in-DOM 1:1 horizontal scroller; Fit/1:1 zoom toggle
- **Terminal**: `forceCols` and `fitToWidth` runtime props for native-width rendering and CSS scale-to-fit
- **Protocol**: `paneCols` field on `TmuxCapturePaneResponsePayload`
- **Agent**: improved provider contract and integration tests for Claude and Kimi
- **App**: pending-create-finalize utility and improved error boundary
- **Daemon**: inject build version at build time via ldflags

### Fixed

- **Terminal**: root div is the 1:1 horizontal scroller so panning works inside the DOM iframe/WebView (an outer RN ScrollView cannot be scrolled from inside the DOM component)
- **Terminal**: eliminate snapshot flicker with an in-place repaint — no full `terminal.reset()` on every poll (fixed the "Thinking…" spinner flicker)

### Changed

- **Tmux pane**: stop requesting rewrapped `cols` from the daemon; render the native grid directly instead of a lossy rewrapped approximation

## [0.6.5] - 2026-06-19

### Fixed

- **CI**: Add missing `build:workspace-deps` step before app typecheck in CI workflow
- **Daemon**: Fix data race in `readLoop` by passing ptmx as parameter instead of reading struct field
- **Daemon**: Fix data race on `pingCount` in `TestConsumeSSE_HeartbeatResetExtendsTimeout`
- **Daemon**: Fix data race in `fakeGitCommander` test helper with closed flag
- **Daemon**: Increase timeouts for flaky integration tests under race detector

## [0.6.3] - 2026-06-17

### Fixed

- **Tmux dashboard**: Move HH:MM and relative time computation to daemon for app/web data consistency
- **Tmux dashboard**: Show HH:MM unconditionally outside statusLine block

## [0.6.0] - 2026-06-10

### Added

- **TurnGuard**: Turn-level serialization guard for agent base, migrated claude/kimi/pi providers
- **PermissionManager.RegisterWithTimeout**: Timeout-aware permission registration for agents
- **Typed provider sentinel errors**: Define typed errors across agent providers
- **SSE heartbeat**: Heartbeat for opencode agent to prevent false-positive idle timeout

### Fixed

- **Timeline**: Reset cursor on newer epoch instead of dropping events
- **Opencode**: Fix cross-device sync and `session_closed` typing in daemon/protocol/app-bridge

### Changed

- **Tmux pane**: Optimize rendering with FlatList virtualization and incremental content transfer
- **Tmux pane**: Reorganize key buttons into grouped View and Send sections
- **Tmux pane**: Make Home/End buttons stack vertically on narrow screens
- Migrate claude, kimi, and pi agents to TurnGuard for turn serialization
- Remove dead startup health check in claude agent
- Add tmux pane rendering optimization analysis doc
- Add network-data-state architecture synthesis doc

## [0.5.0] - 2026-06-08

### Added

- **Configurable tmux agent names**: Users can add custom agent names (e.g. aider, codex) via Settings > Host > Tmux agents; built-in defaults always active
- **Codex agent support**: Added "codex" to built-in tmux agent detection list

### Changed

- **Compact agent detail format in tmux dashboard**: Agent cards now show `S:session W:window P:pane PID:pid` on a single line instead of 4 separate lines
- **Removed redundant status line segments**: statusLeft and statusCenter no longer rendered in agent cards (already captured in compact detail line)
- **Split pane title and timestamp**: statusRight now displays pane title and time/date on separate lines

## [0.4.0] - 2026-06-06

### Added

- **Custom terminal themes for tmux-pane**: Theme picker with "System" (default), "Dark", "Light", and popular presets (Midnight, Ghostty, Solarized Dark, Monokai, Dracula). Picked themes fully replace the default colors
- **Tmux window list in dashboard status line**: Shows window info (e.g., `0:claude*`) alongside status-left and status-right
- **ANSI text rendering in dashboard status line**: Status line segments now render with proper ANSI color support

### Removed

- **Host tmux theme dependency**: tmux-pane no longer fetches colors from the host tmux session; uses selected terminal theme instead

## [0.2.0] - 2026-06-03

### Added

- **Timezone-aware cron scheduling**: Users input cron time in their local timezone; frontend converts to UTC for storage; backend evaluates UTC expressions directly; display converts back to local time in 24-hour format
- **Timezone field to ScheduleCadence protocol** (Go + TypeScript)
- **Cron-timezone utilities**: `detectTimezone`, `cronToUTC`, `cronFromUTC`, `describeCron`
- **fixupNextRunAt**: Self-heal stale stored values on daemon load
- **Redesigned create/edit modals**: Frequency presets, time input, timezone display
- **Friendly cadence text**: Display "每天 00:25" and raw UTC expression in detail screen
- **Local timezone display**: Timestamps in local timezone with 24-hour format (zh-CN locale)

### Fixed

- **NextRunAt double-conversion bug**: Evaluate cron in UTC since expression is already UTC

### Changed

- **Schedule Management UI**: Fully implemented with timezone-aware scheduling
- **Documentation**: Updated to reflect schedule feature completion and timezone support

## [0.1.0] - 2026-06-01

### Added

- Initial release of Solo AI coding assistant platform
- **AI Agent system**: Multi-provider support (Claude, Kimi, OpenCode, Pi, Mock)
- **Session management**: WebSocket multi-socket architecture with graceful reconnection
- **Workspace integration**: Git workflow, terminal, file operations
- **Cross-platform client**: iOS/Android/Web with React Native/Expo
- **Relay server**: E2EE encrypted remote connectivity
- **CLI tool**: Daemon, agent, and provider management
- **Push notifications**: Expo Push API integration
- **Testing**: 207 app unit tests, 129 daemon tests, 30 E2E tests
