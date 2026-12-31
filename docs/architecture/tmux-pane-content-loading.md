# Tmux Pane Content Loading

> Dashboard-driven tmux agent discovery, pane content capture with ANSI rendering, periodic polling, and keystroke injection — all via the standard Client → App-Bridge → Relay → Daemon pipeline.

- Status: **Implemented**
- Author: Andy
- Created: 2026-06-05
- Updated: 2027-01-01

## 1. Overview

This document describes the end-to-end flow for loading tmux pane content into the Solo mobile/web app. The system supports:

- **Agent detection**: Scanning all connected hosts for AI agent panes (Claude, OpenCode, Qoder, Pi, Cursor, Kimi, etc.)
- **Pane capture**: Streaming tmux pane content with ANSI escape sequences preserved
- **Live polling**: Automatic refresh while the pane screen is visible and the app is in the foreground
- **Push-driven refresh**: Daemon detects pane activity and pushes `tmux/pane_changed`, triggering an immediate refetch instead of waiting for the next poll tick
- **Key injection**: Sending keystrokes to a remote tmux pane
- **New session creation**: Create new tmux sessions directly from the dashboard
- **Non-agent pane display**: Browse and interact with non-agent tmux panes (shells, editors, etc.)
- **Command history**: Inspect and reuse saved agent launch commands
- **Input history**: Deduplicated user text inputs (with usage counters) recorded by the daemon and returned in the `list-agents` response as `inputHistory`
- **Terminal themes**: User-selected theme presets (system, dark, light, bash, auto) for consistent terminal appearance
- **ANSI rendering**: Full ANSI color support in pane content and dashboard status lines
- **Window list**: Tmux window information displayed in dashboard status line

All tmux operations are proxied through the existing WebSocket session infrastructure (Client ↔ App-Bridge ↔ Relay ↔ Daemon) using correlated request/response messages.

## 2. Overall Architecture

### 2.1 Four-Layer Data Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 1: App (React Native)                                        │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────┐  │
│  │ TmuxDashboard   │  │ TmuxPaneScreen  │  │  useAppVisible      │  │
│  │   (agent list)  │  │  (content view) │  │  (foreground hook)  │  │
│  └────────┬────────┘  └────────┬────────┘  └─────────────────────┘  │
│           │                    │                                      │
│  ┌────────▼────────────────────▼────────┐                            │
│  │      Zustand: tmux-agent-store       │                            │
│  │   (live pane + recovery target)      │                            │
│  └────────┬─────────────────────────────┘                            │
└───────────┼──────────────────────────────────────────────────────────┘
            │
            ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 2: App Hooks + App-Bridge (TypeScript)                       │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────┐  │
│  │ useAggregated   │  │ useTmuxCapture  │  │  useTmuxStatusLines │  │
│  │   TmuxAgents    │  │     Pane        │  │                     │  │
│  └────────┬────────┘  └────────┬────────┘  └──────────┬──────────┘  │
│           │                    │                       │              │
│  ┌────────▼────────────────────▼───────────────────────▼──────────┐  │
│  │       DaemonClient → client.terminal (WebSocket RPC)           │  │
│  │  tmuxListAgents()  tmuxCapturePane()  tmuxSendKeys()          │  │
│  │  tmuxStatusLine()                                              │  │
│  └────────┬────────────────────────────────────────────────────────┘  │
└───────────┼──────────────────────────────────────────────────────────┘
            │  WebSocket (correlated session request / response)
            ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 3: Network Transport                                         │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │                    Relay Server                                │  │
│  │         (forward encrypted WS frames)                        │  │
│  └─────────────────────────┬─────────────────────────────────────┘  │
└────────────────────────────┼────────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 4: Daemon (Go)                                               │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────┐  │
│  │  Session WS     │  │  scanTmuxAgents │  │ captureTmuxPane     │  │
│  │   Handlers      │  │   (3 layers)    │  │ (-p -e -S -200)     │  │
│  └────────┬────────┘  └────────┬────────┘  └──────────┬──────────┘  │
│           │                    │                       │              │
│  ┌────────▼────────────────────▼───────────────────────▼──────────┐  │
│  │                     tmux subprocess                             │  │
│  │  list-panes  │  capture-pane  │  send-keys  │  new-session  │  display-message │  │
│  └─────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

### 2.2 Component Responsibilities

| Layer | Component | Responsibility |
|---|---|---|
| App | `TmuxDashboardScreen` | Displays aggregated agent list, non-agent panes, command history, and new session creation from all connected hosts |
| App | `TmuxPaneScreen` | Renders captured pane content with ANSI colors, handles input |
| App | `tmux-agent-store` | Zustand store holding selected `serverId` + `paneId` |
| App | `useAggregatedTmuxAgents` | Parallel `useQueries` across all hosts for agent discovery (`app/src/hooks/use-tmux-agents.ts`) |
| App | `useTmuxCapturePane` | Adaptive-polling `useQuery` for pane content with foreground awareness (`app/src/hooks/use-tmux-capture-pane.ts`) |
| App | `useTmuxNewSession` | Hook for creating new tmux sessions with optional working directory and command |
| App-Bridge | `DaemonClient` / `TerminalRpc` | WebSocket RPC client exposing typed tmux methods (`client.terminal.*`; flat `DaemonClient.tmux*` wrappers are deprecated) |
| Daemon | `session_register_handlers.go` | Routes tmux messages to handler functions |
| Daemon | `session_tmux*.go` | Executes tmux subprocesses and parses output (handlers in `session_tmux.go`; scanning in `session_tmux_scan.go`; capture in `session_tmux_pane.go`; keys/session/status-line in `session_tmux_session.go`) |

## 3. Agent List Scanning Flow

### 3.1 Dashboard Entry

When the user navigates to **Tmux Dashboard**, the app calls `useAggregatedTmuxAgents`, which fires parallel `useQueries` — one per connected host — to discover AI agent panes.

```
TmuxDashboardScreen
        │
        ▼
useAggregatedTmuxAgents (useQueries per host)
        │
        ├──► host A client.terminal.tmuxListAgents()
        ├──► host B client.terminal.tmuxListAgents()
        └──► host C client.terminal.tmuxListAgents()
                 │
                 ▼
        scanTmuxAgents() on each Daemon
                 │
                 ▼
        tmux list-panes -a -F "..."
                 │
                 ▼
        parseTmuxPaneLines() ──► 3-layer detection
                 │
                 ▼
        Return []TmuxAgentInfo
```

### 3.2 Three-Layer Detection Rules

The daemon parses every tmux pane via `parseTmuxPaneLines()`. Detection proceeds through three layers until a match is found.

| Layer | Source | Logic | Example |
|---|---|---|---|
| **Layer 1** | `pane_current_command` | Exact match against known agent binaries | `claude`, `opencode`, `qodercli`, `pi`, `cursor`, `kimi`, `kimi-cli`, `codex` |
| **Layer 2** | `pane_title` | Extract agent name from title, Unicode → ASCII normalization | `π` → `pi` |
| **Layer 3** | Child processes | Recursive check via `pgrep -P {panePid}` + `ps -o comm=` | Agent spawned as child of shell |

```go
// daemon/internal/server/session_tmux_scan.go
// scanTmuxAgents executes:
tmux list-panes -a -F "#{pane_id}|#{pane_index}|#{pane_pid}|#{pane_current_command}|#{session_name}|#{window_name}|#{pane_current_path}|#{pane_title}|#{window_activity}"
```

The output is line-split and parsed into `TmuxAgentInfo` structs. Only panes that match at least one layer are returned.

### 3.3 React Query Configuration (Agent List)

| Parameter | Value | Rationale |
|---|---|---|
| `refetchInterval` | adaptive via `computeAdaptiveQueryInterval` (150ms active / 1s warm / 5s idle), gated by `useAppVisible` | Refresh quickly while panes are changing; save battery when idle or backgrounded |
| `placeholderData` | `keepPreviousData` | Prevent flicker on refetch |
| `retry` | `1` | One retry on transient network errors |

## 4. Pane Content Capture Flow

### 4.1 Core Loading Sequence

When the user selects an agent pane, the app stores the selected agent/pane object in `tmux-agent-store` (`setSelectedAgent`) and navigates to `TmuxPaneScreen`. The screen mounts `useTmuxCapturePane`, which begins polling.

```
User taps agent pane
        │
        ▼
tmux-agent-store.setSelectedAgent(agent)
        │
        ▼
Router → TmuxPaneScreen
        │
        ▼
useTmuxCapturePane(paneId)
        │
        ├── staleTime: 5s ──► cache hit? return cached
        │
        └── miss ──► client.terminal.tmuxCapturePane(paneId, -scrollbackLines, lastContentHash?, cols?)
                          │
                          ▼
                   captureTmuxPane(paneID, startLine, cols)
                          │
                          ▼
                   tmux capture-pane -t {paneId} -p -e -S -200
                          │
                          ▼
                   Return content string (with ANSI codes)
```

### 4.2 Capture Command Parameters

```
tmux capture-pane -t {paneId} -p -e -S {startLine}
```

| Flag | Meaning |
|---|---|
| `-p` | Print captured content to stdout instead of pasting to a buffer |
| `-e` | Preserve ANSI escape sequences (colors, styles) |
| `-J` | Only when rewrapping to a requested width. Native grid captures preserve physical lines. |
| `-S {startLine}` | Start capture from this line (negative = scrollback from bottom; e.g. `-S -200` = last 200 lines) |

**Default**: `-200` (last 200 lines). When the user scrolls up and requests more history, the app sends progressively larger negative values (`-400`, `-600`, … up to `-5000`).

The request also carries an optional `lastContentHash` (daemon skips returning content when the hash matches — response `changed: false`) and an optional `cols` (daemon rewraps the captured content to the client's column width via `wrapContentToCols`).

#### Remote cursor and geometry

A host advertising `tmuxGrid` obtains the pane metadata and physical rows in the same tmux command queue. The optional `cursor` object contains zero-based cell coordinates, pane height, cursor visibility, alternate screen and copy mode flags, foreground program, pane PID and a flag that blocks input for unusable or synchronized panes. The response carries metadata even on a content hash hit. Rewrapped captures have no cursor. A legacy host keeps the docked composer. A grid-capable host with a failed capture must refresh before accepting input.

The interactive console always requests the physical grid without `cols`. Without a saved preference, windows with a short side below 600 logical pixels start in Wrap. Wider windows start in Fit. Both the live and legacy consoles use the same three-way selector. The DOM measures the available columns at the original font size. `tmux-reflow.ts` uses xterm's Unicode 11 cell widths to split each physical row and map the cursor and history boundary to display rows. Resizing reuses the captured rows. Patches restore the active SGR style at the first changed row and repaint its continuations. The desktop tmux window and input coordinates stay unchanged. Legacy hosts use xterm's own line wrapping with the docked editor.

`tmux-grid-view.ts` maps the live cell to the xterm viewport, accounting for scrollback, horizontal pan and the scale applied by Fit mode. For a reader above the bottom, it records the physical row and continuation column at the top of the viewport. When the new grid has finished painting, it maps that position back to a display row, bounded by available scrollback. Width and scaling changes apply in a single resize. The original horizontal offset stays in memory only while the pane is mounted. It measures the DOM screen after writes and resizes and sends changed coordinates to the native editor. A bounded native multiline field retains the IME composition while the underlying terminal changes. Only short taps on the live view start input. The native field stays local until explicit submission. Sensitive prompts hide the composer and AI controls.

#### History and fullscreen Codex

The live console shows **Older output** when `cursor.historyLines` exceeds the requested history depth and the request is below 5000 lines. The daemon samples tmux's `history_size` alongside the grid, including on content hash hits. On older grid hosts a frame shorter than the requested range plus the pane height indicates the end of history.

Fullscreen Codex manages its own transcript. For a live, verified Codex pane with `cursor.codexPaging`, the console indicates that paging moves the shared desktop view. Scroll within the captured frame normally. Starting a new vertical drag at the top and pulling down requests `PageUp`. Starting at the bottom and pulling up requests `PageDown`. The header arrow returns to the latest output with `Ctrl+End` and scrolls the local view to the bottom. Pausing refresh keeps gestures local.

A shared page turn requires an explicit Codex target, a live alternate screen and the original session and pane PID. The host checks these conditions again in tmux immediately before dispatch. Editing, sensitive prompts, active assistance, text selection, cancelled touches and short pulls cannot trigger a shared page turn by swiping. Reads can follow a redraw, but the client never retries a paging key. An older host without the capability keeps local scrolling.

#### Fullscreen Pi transcripts

Pi keeps its transcript in the application when it uses the alternate screen. In that mode, even a very large `capture-pane -S` range can return only the visible terminal frame. For a selected Pi agent the text view checks the optional `piPaging` flag on every capture, including unchanged responses. Hosts without that flag retain ordinary tmux scrollback.

- Scroll within the current frame normally. A new downward pull at the top requests **Earlier** (`PageUp`). A new upward pull at the bottom requests **Newer** (`PageDown`). **Latest** (`Ctrl+End`) returns Pi to the end of its transcript. The floating arrow only scrolls the phone’s current frame.
- These keys move the shared Pi view on the host. The daemon checks the session, pane PID, alternate screen and foreground program again at dispatch. Paging is unavailable in tmux copy mode. The supported foreground signatures are `pi` and `node` with a title starting with `π`. Pi handles each key according to its active overlay and keybindings.
- The client releases the paused frame and refreshes again after Pi has had time to redraw, including with **Auto** off. It never retries a page key. Restored scroll offsets, momentum, short pulls and text selection do not send keys.

### 4.3 React Query Configuration (Pane Capture)

| Parameter | Value | Rationale |
|---|---|---|
| `staleTime` | `5_000` ms | Content changes actively; 5s keeps it reasonably fresh |
| `refetchInterval` | adaptive via `computeAdaptiveQueryInterval`: `150ms` while content changed within the last 5s, `1000ms` for 5–10s, `5000ms` when stable >10s; gated by `useAppVisible` + Auto toggle | Near-live updates while the pane is active, battery saver when idle |
| `placeholderData` | Same host and pane identity only | Reuse a previous frame while loading another range. Each range owns its own content hash. |
| `retry` | `1` | One retry on transient failures |

### 4.4 Rendering Pipeline

Captured content flows through ANSI parsing before display:

```
Raw content (ANSI string)
        │
        ▼
parseAnsi() ──► structured spans with color/style
        │
        ▼
AnsiTextContent component
        │
        ▼
detectColorsFromAnsi() ──► extract content colors
        │
        ▼
resolveTerminalColors(theme, contentColors)
        │
        ▼
Final rendered terminal view
```

## 5. Lazy History Loading

When a user scrolls toward the top of the pane content, the app automatically loads older history lines in increments of 200.

### 5.1 Scroll-Driven Loading

`TmuxPaneOutput` follows the latest output until the user scrolls away. It then holds the displayed frame in memory while captures continue. A floating button returns to live output and shows **New output** when the captured text has changed. The button disappears at the bottom.

On native platforms an inverted FlatList displays rows in reverse data order. Offset zero always points to the newest row, including when the keyboard or a wrapped line changes height. Web uses chronological DOM order for selection and follows content size changes while at the bottom. Neither path schedules a delayed scroll on every capture. Equal ANSI rows retain their rendered text even when another row changes.

At the oldest visible edge, the client requests another 200 lines. While the request runs, or if it fails, the last readable frame stays on screen. An expanded range is revalidated before display. Web compensates for the cumulative height of prepended rows as they are measured. Native restores a distance from the bottom, waiting for more rows if the requested offset exceeds the first measured batch. Older saved positions measured from the top are converted after reaching the end of the list.

### 5.2 Scrollback Limits

| Parameter | Value |
|---|---|
| Initial scrollback | `200` lines |
| Increment per load | `200` lines |
| Maximum scrollback | `5_000` lines |
| Trigger threshold | Within 20 layout units of the oldest edge, away from the bottom |

### 5.3 Scrollback Reset

When the user switches to a different pane (`paneId` changes), `scrollbackLines` resets to the default `200` automatically.

## 6. Automatic Polling Mechanism

### 6.1 Foreground Awareness

When the app moves to the background, `useAppVisible` pauses polling and push updates. On return, the client keeps the last frame visible while it verifies the pane. With Auto enabled, a successful check triggers an immediate capture and resumes adaptive polling. The interval is 150 ms for the first five seconds after content changes, one second for the next five seconds and five seconds when stable.

```
App State
    │
    ├── Foreground ──► adaptive refetchInterval: 150ms / 1s / 5s (active)
    │
    └── Background ──► pause refetch (no network, no CPU)
         │
         └── Return Foreground ──► verify identity ──► resume if Auto is on
```

### 6.2 Data Freshness Strategy

| Strategy | Implementation |
|---|---|
| Cached capture | Normal reads are fresh for five seconds. A history expansion revalidates its own range immediately. |
| Pause on background | `useAppVisible` disables interval when app not focused |
| Quick retry | `retry: 1` handles transient WS blips without user-visible error |
| First capture | After verification, show progress only if there is no frame after 500 ms. At eight seconds show "Pane content too large or unavailable". |

### 6.3 Auto Refresh Toggle

Users can disable automatic polling via an **"Auto" toggle** in the header. Default is **on**.

| State | Behavior |
|---|---|
| **Auto ON** (default) | Adaptive `refetchInterval` (150ms/1s/5s) active while visible. Updates follow the bottom until the user scrolls away |
| **Auto OFF** | Polling and push refresh stop. Use **Pane options → Refresh** to fetch manually |

This prevents the pane from jumping to the latest output while the user is scrolling up to read history.

### 6.4 Push-Driven Refresh

Polling alone introduces up to one poll interval of latency between new output appearing in tmux and the app displaying it. To close this gap, the daemon runs a server-level **`TmuxPaneWatcher`** that detects pane activity and pushes a `tmux/pane_changed` notification. The app refetches the affected pane immediately rather than waiting for the next adaptive-poll tick. Polling remains as a fallback for safety.

```
Daemon: TmuxPaneWatcher.loop() (every 500ms)
        │
        ▼
tmux list-panes -a -F "#{pane_id} #{window_activity}"
        │
        ▼
compare window_activity vs lastActivity[paneId]
        │
        ├── advanced ──► collect changed paneIds
        │                    │
        │                    ▼
        │       broadcast tmux/pane_changed { paneIds }
        │                    │
        └── unchanged ──► no-op
                             │
                             ▼ (WebSocket push, no requestId)
App: useTmuxCapturePane subscribes via client.on("tmux/pane_changed")
        │
        ▼
payload.paneIds.includes(paneId)? ──► refetch() immediately
```

**Watcher characteristics:**

| Property | Value | Rationale |
|---|---|---|
| Scope | One per daemon (server-level) | Single tmux poll loop shared by all sessions |
| Start | Lazy, on first `tmux/list_agents` or `tmux/capture_pane` (`StartOnce`) | No work until a client actually uses tmux |
| Poll interval | `500ms` | Low activity-detection latency without heavy load |
| Activity signal | `window_activity` timestamp advancing | Cheap, no content transfer in the watch loop |
| Stop | On `WSServer.Close()` | Releases the poll goroutine |
| Pruning | Drops `lastActivity` entries for panes that no longer exist | Prevents unbounded map growth |

The notification is a server-push message (no `requestId`); clients correlate by matching their active `paneId` against `payload.paneIds`.

### 6.5 Incremental Terminal Repaint (Snapshot Diff)

A changed capture returns the full captured pane text. The grid renderer strips non-SGR controls before writing and addresses only rows in the live viewport. Cursor-only changes update the caret without rewriting text. To avoid repainting the entire xterm buffer on every update (which wastes work and can flicker), `TerminalEmulator` diffs the new snapshot against the previous one line-by-line via `diffSnapshots()`:

| Condition | Action |
|---|---|
| First render, runtime remount, or line count changed | Full in-place rewrite (`\x1b[3J\x1b[H…\x1b[J`) |
| Changed lines ≤ 80% of total | Emit a minimal patch: per changed line, cursor-position (`\x1b[{row};1H`), clear line (`\x1b[2K`), write new line |
| Changed lines > 80% | Full rewrite (patch would be larger than the content) |
| No change | Skip the write entirely |

This means a typical update (e.g. a spinner or a few new output lines) only repaints the rows that actually changed.

## 7. Dashboard Status Line

On the Agents tab, the dashboard requests one status line per matching host and session. Requests stop when the dashboard loses focus or another tab is selected.

### 7.1 ANSI Text Rendering in Status Line

Agent cards show up to two lines of the title from `status-right`. The ANSI renderer preserves terminal colors. Activity time appears separately in the footer.

### 7.2 Window and Pane Identification

Both live tabs show the session name, window name, pane ID, and PID from the pane scan. Opening a card targets that pane on its owning host.

### 7.3 Status Line Hooks

| Hook | File | Responsibility |
|---|---|---|
| `useTmuxStatusLines` | `use-tmux-status-lines.ts` | Aggregate status lines from multiple hosts for the dashboard (queries `client.terminal.tmuxStatusLine(sessionId)` per session) |

## 8. Terminal Themes

The tmux pane rendering uses user-selected terminal themes instead of extracting colors from the host tmux session. This decouples the app's appearance from the host's tmux configuration.

### 8.1 Theme System Overview

```
User opens Settings
        │
        ▼
Terminal Theme Picker
        │
        ├── System (default, follows OS theme)
        ├── Dark
        ├── Light
        ├── Bash (terminal-native colors)
        └── Auto (auto-detect from content)
        │
        ▼
Selected theme stored in app settings
        │
        ▼
TmuxPaneScreen uses theme for rendering
        │
        ├── Background/foreground colors
        ├── ANSI color mapping (16 colors + 256 palette)
        └── Status line colors
```

### 8.2 Theme Integration with ANSI Rendering

The rendering pipeline merges the selected terminal theme with content-detected ANSI colors:

```
Selected terminal theme (base colors)
        │
        ▼
parseAnsi() ──► structured spans with color/style
        │
        ▼
detectColorsFromAnsi() ──► extract content-specific colors
        │
        ▼
resolveTerminalColors(theme, contentColors)
        │
        ▼
Final rendered terminal view
```

### 8.3 256-Color Palette Detection

The `detect-ansi-colors.ts` utility detects 256-color ANSI sequences and maps them to the terminal theme's color palette. This enables faithful rendering of terminal applications that use extended color codes.

### 8.4 Removed: Host Tmux Theme Extraction

Previously, theme colors were fetched from the host tmux session via `tmux show-options -gv`. This approach was removed because:

- Host tmux configuration varies widely and may not match the app's design
- Theme extraction added latency to the pane loading flow
- User-selected themes provide consistent, predictable appearance

The `TmuxThemeColors` struct and `tmux/get_theme` RPC were removed from the protocol and app-bridge schemas on 2026-09-23; terminal appearance is fully driven by the app's theme presets.

## 9. New Session Creation

Users can create new tmux sessions directly from the dashboard without switching to a terminal.

### 9.1 Flow

```
User taps "New" button in dashboard header
        │
        ▼
TextInput appears (session name)
        │
        ▼
User enters name + taps "Create"
        │
        ▼
useTmuxNewSession.createSession(serverId, { name, workingDir?, command? })
        │
        ▼
DaemonClient.tmuxNewSession(name, { workingDir?, command? })
        │
        ▼
tmux new-session -d -s {name} [-c {workingDir}] [{command}]
        │
        ▼
Success → close input, refresh agent list
Error → display error message inline
```

The dashboard sends the name and, when opened from a project, its directory. A Markdown launch also supplies the workspace directory and reviewed command. **Start with unsent draft** launches the chosen CLI and seeds the pane input. Only supported bare Claude and Codex commands offer **Start and send prompt**. Commands with existing flags or subcommands run as displayed without appending another prompt.

### 9.2 Daemon Implementation

```go
// daemon/internal/server/session_tmux_session.go
func createTmuxSession(name string, workingDir *string, command *string) error {
    args := []string{"new-session", "-d", "-s", name}
    if workingDir != nil {
        args = append(args, "-c", *workingDir)
    }
    if command != nil {
        args = append(args, *command)
    }
    // exec with 5s timeout
}
```

### 9.3 Error Handling

| Scenario | Behavior |
|---|---|
| Duplicate session name | tmux returns an error, displayed below the form |
| Invalid working directory | tmux returns error, displayed inline |
| Network timeout | 10-second client-side timeout via `sendCorrelatedSessionRequest` |

## 10. Non-Agent Pane Display

The dashboard shows non-agent tmux panes (shells, editors, etc.) in a separate "Other Panes" tab, grouped by command name.

### 10.1 Pane Grouping

The dashboard scopes both live lists to the current host and optional project directory. Other Panes groups by `currentCmd` and Agents groups by `agentName`. Each tab keeps its own local search and filters. Folder counts respect the selected name and search text. Name counts respect the folder and search text. The dashboard requests session status lines only for matching agents while Agents has focus.

### 10.2 Interaction

Non-agent panes support the same interaction as agent panes:
- Tap to view pane content (navigates to TmuxPaneScreen)
- Session badge showing session name, window, and pane ID
- Working directory display

## 11. Command History

History lists agent launch commands by host. These entries have no working directory, so project filters apply only to the live tabs.

### 11.1 Data Source

Command history is derived from agent scanning — the daemon extracts each detected agent's launch command from the pane's process tree (`extractAgentLaunchCmd`) during `tmux/list_agents` and deduplicates entries in `AgentCommandStore`.

### 11.2 Display

If scanning fails, the daemon reads saved commands without modifying them and returns them alongside the scan error. An active command may be recorded again on the next successful scan after deletion.

Each entry shows its host and last detection time. Users can expand a long command or copy it without running it. Run requires confirmation and starts a new session on the original host in its default directory. A successful launch clears the project scope so the new session can appear. Delete also requires confirmation and targets the original host.

## 12. Slash-Command Filtering

When the user types `/` in the `TmuxPaneScreen` input field, the app offers context-aware slash commands for the selected agent. The command list is defined in `app/src/constants/agent-commands.ts` and filtered by `filterSlashCommands(agentName, input)`.

```ts
// app/src/constants/agent-commands.ts
export interface AgentCommand {
  label: string;
  command: string;
}

export const AGENT_COMMANDS: Record<string, AgentCommand[]> = {
  claude: [
    { label: "compact", command: "/compact" },
    { label: "clear",   command: "/clear" },
    { label: "help",    command: "/help" },
    // ...
  ],
};

export function filterSlashCommands(
  agentName: string,
  input: string,
): AgentCommand[] {
  if (!input.startsWith("/")) return [];
  const query = input.slice(1).toLowerCase();
  const commands = AGENT_COMMANDS[agentName === "qodercli" ? "qoder" : agentName];
  if (!commands) return [];
  if (!query) return commands;
  return commands.filter((c) => c.label.startsWith(query));
}
```

The slash button also opens the suggestions for an existing draft. A selection prefixes ordinary text and file paths, or completes a partial command. The clock button loads input and launch history for the selected host on demand. Both actions fill the editor and leave submission to the user.

## 13. Keystroke Interaction Flow

### 13.1 Restore a pane

The text and xterm screens share `TmuxPaneBoundary`. The recovery key includes `serverId`, `sessionName`, `paneId` and `panePid`. A new tmux server can reuse a pane ID, so the client checks the live agent and non-agent pane list on restore, reconnect and return to the foreground. If a target is unavailable, the user can retry the lookup, copy a draft, choose another pane or return to the project.

A dashboard selection supplies enough metadata to open the terminal immediately. A cold restore shows the navigation header until the lookup returns. When the same pane reconnects briefly or returns to the foreground, the terminal stays mounted with its scroll position, draft, focus and display settings. The lookup runs silently. A different target, a failed identity check or a confirmed offline host clears the preview.

During verification the user can edit the draft locally. The client cancels pending captures and blocks new reads, shortcuts and raw input. After verification it discards queued writes from the previous connection even if the pane key matches. It never resends a draft automatically.

`tmux-pane-recovery-v1` stores up to 20 explicit width choices by pane identity independently of drafts. It also holds the last target and up to 20 recent entries in browser tab `sessionStorage` or native `AsyncStorage`. Storage errors leave editing available in memory. The store contains unsent text, an unresolved delivery marker and, for the text view, the scroll offset and scrollback depth while reading history. Returning to the bottom clears the saved position. xterm shares draft recovery only.

Draft text has no additional application-level encryption. Avoid leaving secrets in an unsent draft. This store excludes terminal output, raw keystrokes, error details and confirmed commands. The daemon's separate input history is described in §11.

### 13.2 Send once and reconcile the result

1. On hosts advertising `guardedTmuxInput`, `useTmuxPaneInput` sends one `tmux/send_input` request with the expected session name, pane ID and pane PID. The daemon targets the pane and tests the session name and PID with `if-shell -F` in the same tmux command. A mismatch returns an error without writing.
2. Drafts and commands use `text` with one optional carriage return. Only a `key` request interprets an allowed shortcut name. Both literal text and `raw` terminal input use hex bytes with `send-keys -H`. Adjacent raw bytes waiting behind an acknowledgement travel together. A failed raw packet blocks subsequent input for review. The client never replays a write after reconnect.
   Older hosts still require a live list lookup followed by `tmux/send_keys`. This path has a race between validation and dispatch. The client rejects ambiguous literal inputs such as `Enter` and `-review` on those hosts. Update the host for the guarded path.
3. The UI interprets the receipt as follows.

| Result | UI and recovery |
|---|---|
| Host accepts the keys | The text pane uses the send button for progress and a check mark for **Delivered to tmux**, keeping the output height stable. The command may still be running. Clear a submitted draft only when its revision is unchanged. |
| Lookup fails or the host returns an error | **Send failed** keeps the draft available for correction or copying. |
| Dispatch started but no receipt arrived | **Delivery unknown** blocks further sends. Inspect the remote pane, then select **I checked** to unlock input. This button sends nothing. Restored in-flight drafts also start in this state. |

The **Interrupt (Ctrl+C)** shortcut sends a key immediately. Slash commands from the live console open in a draft. The text reader’s direct **Clear** action asks for confirmation before sending `/clear`. Creating a new session also disables automatic retries. If creation is unconfirmed, inspect the session list before trying again.

### 13.3 Inline input guards

The live console separates **Keys** from **Tools**. Keys go straight to the host. Tools include refresh controls, input history and **Read & copy**, which opens the reader with the input panel hidden. Selecting a previous command fills the local editor. **Send continue** submits immediately and requires a matching foreground agent. Chinese controls use the same locale as the width selector.

The native composer updates separately from the terminal WebView. The memoized terminal receives new output, geometry, input mode and focus changes. Its callbacks use the latest committed handlers so a draft edit alone does not resend the screen snapshot. While wrapping, the renderer reuses slices of unchanged rows at the same width. It measures both the previous and current cursor rows again because the cursor can add blank continuations.

`useTmuxEntry` chooses Direct for shells and editors, Compose for coding agents, and AI on explicit request. Switching foreground programs, entering a sensitive prompt, changing screen modes or losing verification invalidates queued input and pending paste confirmations. Live sends require both `guardedTmuxInput` and `tmuxGrid`. The daemon checks the expected program, session, pane PID, synchronized input, copy mode and pane liveness in the tmux command queue.

A clipboard paste goes to the local composer. Confirmed multi-line submissions use `tmux/send_input` mode `paste` with a temporary named buffer. The host uses `paste-buffer -p -r` so applications requesting bracketed paste receive delimiters. It deletes the buffer and excludes the text from command history. Plain keystrokes continue to use ordered raw input.

### 13.4 AI-assisted input

Both terminal views share `useTmuxAssistant`. The `tmuxAssistant` capability gates the new `tmux/assist` RPC. The app uses the existing verified target and requests status when the pane reconnects. The operation can be `models`, `status`, `start`, `edit`, `confirm`, `cancel` or `clear`. Acknowledgements are correlated by request ID. The host owns each run independently of the socket and publishes status changes via `tmux/pane_changed` without sending terminal contents. The open view polls while work is pending. Connected clients display in-app notices.

1. The host checks live pane identity and asks local rules for a plan. An explicitly selected provider can make one structured planning call for unrecognized requests. The model selection is bound to the provider ID, endpoint URL and model ID. The host sends at most the selected 10–100 recent lines, capped at 6,000 characters, plus the goal, program metadata, opaque pane IDs and recent action labels. It never sends another pane's capture for planning.
2. The host validates at most eight actions. A run can answer a question, request clarification, submit text to an identified agent, run a command in a shell, send an allowed key, select a visible option, switch panes or windows, or wait for output. An optional final handoff can depend on the previous command failing. The approval request must match the run ID and revision. The host rechecks the destination, program, menu and recent prompt immediately before execution. Copy mode, dead panes and synchronized input block operations.
3. Before writing, the host checkpoints the intent in the task database. Shell commands get random start and end delimiters with a numeric exit status. The host only offers filtered output between matching delimiters for review. If needed it reads up to 2,000 lines locally to find the start. A missing boundary blocks forwarding. Agent or key delivery alone does not establish completion. Terminal observations expire after 24 hours. Cancellation and manual input invalidate outstanding work, including handoffs targeting that pane.
4. On restart the host resumes observation of pending receipts and retains unexpired reviews. Interrupted planning and uncertain writes without a verifiable receipt stop with an unknown outcome. The host never automatically resends input. Recovery requires the same tmux server and live pane. A host reboot that destroys the pane cannot restore its process.

The SQLite journal keeps at most 32 pane records with 20 recent event labels each. Active plans include their proposed input and any filtered handoff excerpt. Completion removes the plan and retains the most recent result or answer. Raw screen snapshots and model credentials are excluded. Clearing an inactive history also removes its displayed result. Model-free suggestions use only the already displayed output on the device.

For a single `send_text` to the current agent, the preview includes any risk warning and one explicit approval submits the message. Editing re-evaluates the warning. Before validation, the host folds redundant trailing `Enter` actions for that same pane into the message. Under the same live target guard, tmux pastes the body with bracketed paste when supported, then sends one separate `Enter` so the agent can distinguish submission from pasted text. No retry injects another key.

## 14. Protocol Message Definitions

### 11.1 Go (protocol/message_tmux.go; `tmux/pane_changed` in protocol/message_tmux_notify.go)

```go
// Agent metadata
type TmuxAgentInfo struct {
    SessionName           string `json:"sessionName"`
    WindowName            string `json:"windowName"`
    PaneID                string `json:"paneId"`
    PaneIndex             int    `json:"paneIndex"`
    PanePID               int    `json:"panePid"`
    AgentName             string `json:"agentName"`
    CurrentCmd            string `json:"currentCmd"`
    WorkingDir            string `json:"workingDir"`
    Title                 string `json:"title,omitempty"`
    GitCommit             string `json:"gitCommit,omitempty"`
    Status                string `json:"status,omitempty"`   // "active" (default/omitted) or "exited"
    Activity              string `json:"activity,omitempty"` // "busy", "idle", or "" (unknown)
    LaunchCmd             string `json:"launchCmd,omitempty"`
    LastContentChange     int64  `json:"lastContentChange"`
    LastContentChangeHHMM string `json:"lastContentChangeHHMM,omitempty"`
    LastContentChangeAgo  string `json:"lastContentChangeAgo,omitempty"`
}

// List agents
type TmuxListAgentsRequest  struct { Type string; RequestID string }
type TmuxListAgentsResponse struct { Type string; Payload TmuxListAgentsResponsePayload }

// Deduplicated coding agent launch command
type AgentCommandEntry struct {
    AgentName string `json:"agentName"`
    LaunchCmd string `json:"launchCmd"`
    LastSeen  string `json:"lastSeen"`
}

// Deduplicated user text input with a usage counter for frequency ranking
type TmuxInputEntry struct {
    Text     string `json:"text"`
    Count    int    `json:"count"`
    LastUsed string `json:"lastUsed"`
}

type TmuxListAgentsResponsePayload struct {
    RequestID      string              `json:"requestId"`
    Agents         []TmuxAgentInfo     `json:"agents"`
    OtherPanes     []TmuxPaneInfo      `json:"otherPanes"`
    CommandHistory []AgentCommandEntry `json:"commandHistory,omitempty"`
    InputHistory   []TmuxInputEntry    `json:"inputHistory,omitempty"`
    Error          *string             `json:"error"`
}

// Capture pane (LastContentHash enables hash-based skip; Cols requests
// server-side rewrap to the client's column width)
type TmuxCapturePaneRequest struct {
    Type            string  `json:"type"`
    PaneID          string  `json:"paneId"`
    StartLine       *int    `json:"startLine,omitempty"`
    LastContentHash *string `json:"lastContentHash,omitempty"`
    Cols            *int    `json:"cols,omitempty"`
    RequestID       string  `json:"requestId"`
}
type TmuxCapturePaneResponse struct { Type string; Payload TmuxCapturePaneResponsePayload }
type TmuxCapturePaneResponsePayload struct {
    RequestID   string  `json:"requestId"`
    Content     string  `json:"content"`
    Changed     *bool   `json:"changed,omitempty"`
    ContentHash *string `json:"contentHash,omitempty"`
    PaneCols    *int    `json:"paneCols,omitempty"`
    Error       *string `json:"error"`
}

// Send keys
type TmuxSendKeysRequest  struct { Type string; PaneID string; Keys string; SendEnter *bool; RequestID string }
type TmuxSendKeysResponse struct { Type string; Payload TmuxSendKeysResponsePayload }
type TmuxSendKeysResponsePayload struct {
    RequestID string  `json:"requestId"`
    Error     *string `json:"error"`
}

// New session
type TmuxNewSessionRequest struct {
    Type       string  `json:"type"`
    Name       string  `json:"name"`
    WorkingDir *string `json:"workingDir,omitempty"`
    Command    *string `json:"command,omitempty"`
    RequestID  string  `json:"requestId"`
}
type TmuxNewSessionResponse struct { Type string; Payload TmuxNewSessionResponsePayload }
type TmuxNewSessionResponsePayload struct {
    RequestID   string  `json:"requestId"`
    SessionName string  `json:"sessionName"`
    Error       *string `json:"error"`
}

// Pane changed (server-push notification, no requestId)
type TmuxPaneChangedNotification struct {
    Type    string                 `json:"type"`    // "tmux/pane_changed"
    Payload TmuxPaneChangedPayload `json:"payload"`
}
type TmuxPaneChangedPayload struct {
    PaneIDs []string `json:"paneIds"`
}
```

### 11.2 TypeScript Zod (app-bridge/src/server/tmux/rpc-schemas.ts)

```typescript
export const TmuxAgentInfoSchema = z.object({
  sessionName: z.string(),
  windowName: z.string(),
  paneId: z.string(),
  paneIndex: z.number().int(),
  panePid: z.number().int(),
  agentName: z.string(),
  currentCmd: z.string(),
  workingDir: z.string(),
  status: z.string().optional(),
  activity: z.string().optional(),
  launchCmd: z.string().optional(),
  lastContentChange: z.number().int().optional(),
  lastContentChangeHHMM: z.string().optional(),
  lastContentChangeAgo: z.string().optional(),
});

export const TmuxListAgentsRequestSchema = z.object({
  type: z.literal("tmux/list_agents"),
  requestId: z.string(),
});

export const TmuxInputEntrySchema = z.object({
  text: z.string(),
  count: z.number().int(),
  lastUsed: z.string(),
});

export const TmuxListAgentsResponseSchema = z.object({
  type: z.literal("tmux/list_agents/response"),
  payload: z.object({
    requestId: z.string(),
    agents: z.array(TmuxAgentInfoSchema).nullish().default([]),
    otherPanes: z.array(TmuxPaneInfoSchema).nullish().default([]),
    commandHistory: z.array(AgentCommandEntrySchema).nullish().default([]),
    inputHistory: z.array(TmuxInputEntrySchema).nullish().default([]),
    error: z.string().nullable(),
  }),
});

export const TmuxCapturePaneRequestSchema = z.object({
  type: z.literal("tmux/capture_pane"),
  paneId: z.string(),
  startLine: z.number().int().optional(),
  lastContentHash: z.string().optional(),
  cols: z.number().int().optional(),
  requestId: z.string(),
});

export const TmuxCapturePaneResponseSchema = z.object({
  type: z.literal("tmux/capture_pane/response"),
  payload: z.object({
    requestId: z.string(),
    content: z.string(),
    changed: z.boolean().optional(),
    contentHash: z.string().optional(),
    paneCols: z.number().int().optional(),
    error: z.string().nullable(),
  }),
});

export const TmuxSendInputRequestSchema = z.object({
  type: z.literal("tmux/send_input"),
  paneId: z.string(),
  panePid: z.number().int().positive(),
  sessionName: z.string(),
  mode: z.enum(["text", "key", "raw"]),
  keys: z.string(),
  sendEnter: z.boolean(),
  requestId: z.string(),
});

// Legacy requests and guarded requests share the response below.
export const TmuxSendKeysRequestSchema = z.object({
  type: z.literal("tmux/send_keys"),
  paneId: z.string(),
  keys: z.string(),
  sendEnter: z.boolean().optional(),
  requestId: z.string(),
});

export const TmuxSendKeysResponseSchema = z.object({
  type: z.literal("tmux/send_keys/response"),
  payload: z.object({
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const TmuxNewSessionRequestSchema = z.object({
  type: z.literal("tmux/new_session"),
  name: z.string(),
  workingDir: z.string().optional(),
  command: z.string().optional(),
  requestId: z.string(),
});

export const TmuxNewSessionResponseSchema = z.object({
  type: z.literal("tmux/new_session/response"),
  payload: z.object({
    requestId: z.string(),
    sessionName: z.string(),
    error: z.string().nullable(),
  }),
});

export const TmuxPaneChangedNotificationSchema = z.object({
  type: z.literal("tmux/pane_changed"),
  payload: z.object({
    paneIds: z.array(z.string()),
  }),
});
```

The same file also defines schemas for `tmux/kill_session`, `tmux/delete_command_history`, and `tmux/status_line` (request/response pairs).

## 15. Error Handling and Edge Cases

| Scenario | Behavior |
|---|---|
| **Pane content too large / slow** | After eight seconds without a first frame, `TmuxPaneLoading` shows "Pane content too large or unavailable". |
| **Send-keys failure** | Preserve the draft and distinguish an explicit error from a missing receipt (§13.2). |
| **Transport disposed during request** | Read operations using the default `withLiveTmuxClient` policy can retry. Pane input and new-session creation explicitly opt out. |
| **Component crash** | `ErrorBoundary` wraps both `TmuxDashboardScreen` and `TmuxPaneScreen` |
| **Host disconnects** | Agent list query for that host fails gracefully; other hosts continue to display |
| **Pane closed while viewing** | Next capture request returns error; UI shows unavailable state |
| **Tmux operation failure** | User-friendly error messages with actionable recovery suggestions (e.g., "tmux not installed", "session not found") instead of raw error strings |
| **App backgrounded** | `useAppVisible` pauses `refetchInterval` → no polling, no battery drain |
| **Auto refresh off + user reading history** | The reader keeps the current frame. **Pane options → Refresh** requests a new capture. |
| **Race: old response after pane switch** | React Query key includes `paneId` → stale responses are ignored automatically |

## 16. Related Files

| File | Role |
|---|---|
| `app/src/app/tmux-dashboard.tsx` | Dashboard screen — entry point for agent discovery |
| `app/src/screens/tmux-live-console.tsx` | Interactive xterm, paging and input hints |
| `app/src/components/tmux-console-controls.tsx` | Input modes, terminal keys and reading tools |
| `app/src/hooks/use-tmux-entry.ts` | Entry modes and input guards |
| `app/src/components/tmux-inline-editor.tsx` | Native draft, slash commands and history |
| `app/src/terminal/runtime/tmux-grid-view.ts` | DOM cursor, tap and clipboard handling |
| `app/src/app/tmux-pane.tsx` | Pane screen — content rendering and input |
| `app/src/stores/tmux-agent-store.ts` | Current live pane selection |
| `app/src/stores/tmux-recovery-store.ts` | Draft revisions, pane identity and persisted recovery state |
| `app/src/components/tmux-pane-boundary.tsx` | Live target lookup before mounting either pane view |
| `app/src/hooks/use-tmux-pane-input.ts` | Shared send logic and receipt handling |
| `app/src/components/tmux-send-feedback.tsx` | Delivery status and recovery actions |
| `app/src/hooks/use-tmux-agents.ts` | `useAggregatedTmuxAgents` hook |
| `app/src/hooks/use-tmux-capture-pane.ts` | `useTmuxCapturePane` hook — polling plus push-driven refetch on `tmux/pane_changed` |
| `app/src/terminal/runtime/snapshot-diff.ts` | `diffSnapshots` — line-level diff producing a minimal ANSI patch or full-rewrite decision |
| `app/src/hooks/use-tmux-status-lines.ts` | `useTmuxStatusLines` hook — aggregate status lines from multiple hosts |
| `app/src/hooks/use-tmux-new-session.ts` | `useTmuxNewSession` hook — create new tmux sessions from the dashboard |
| `app/src/styles/terminal-themes.ts` | 5 terminal theme presets (`system`, `dark`, `light`, `bash`, `auto`) |
| `app/src/components/ansi-text-renderer.tsx` / `ansi-text-line.tsx` | ANSI escape sequence rendering components |
| `app/src/components/error-boundary.tsx` | React error boundary for crash protection |
| `app/src/utils/resolve-terminal-colors.ts` | Resolve effective terminal colors from theme preset + content-detected colors |
| `app/src/utils/detect-ansi-colors.ts` | 256-color palette detection from ANSI content |
| `app/src/utils/tmux-rpc.ts` | `withLiveTmuxClient` wrapper |
| `app/src/constants/agent-commands.ts` | Slash-command definitions and `filterSlashCommands` |
| `app-bridge/src/client/terminal-rpc.ts` | `TerminalRpc` — canonical tmux methods: `tmuxListAgents`, `tmuxCapturePane`, `tmuxSendInput`, `tmuxSendKeys`, `tmuxStatusLine`, `tmuxNewSession`, `tmuxKillSession`, `tmuxDeleteCommandHistory` (flat `DaemonClient.tmux*` wrappers are deprecated) |
| `app-bridge/src/server/tmux/rpc-schemas.ts` | Zod schemas for all tmux RPC messages (including `TmuxNewSessionRequestSchema`, `TmuxNewSessionResponseSchema`) |
| `daemon/internal/server/session_register_handlers.go` | WebSocket handler registration (`tmux/list_agents`, `tmux/capture_pane`, `tmux/send_input`, `tmux/send_keys`, `tmux/new_session`, `tmux/kill_session`, `tmux/delete_command_history`, `tmux/status_line`) |
| `daemon/internal/server/session_tmux.go` | Tmux message handlers (`handleTmuxListAgents`, `handleTmuxCapturePane`, `handleTmuxSendKeys`, `handleTmuxNewSession`, `handleTmuxKillSession`, `handleTmuxDeleteCommandHistory`, `handleTmuxStatusLine`) |
| `daemon/internal/server/session_tmux_scan.go` | `scanTmuxAgents`, `parseTmuxPaneLines` — 3-layer agent detection |
| `daemon/internal/server/session_tmux_pane.go` | `captureTmuxPane` — pane capture with content-hash dedup and column rewrap |
| `daemon/internal/server/tmux_input.go` | Validate target, encode text and raw bytes, dispatch shortcuts |
| `daemon/internal/server/session_tmux_session.go` | `sendKeysToTmuxPane`, `createTmuxSession`, `extractTmuxStatusLine` |
| `daemon/internal/server/agent_command_store.go` / `input_history_store.go` | Command history and deduplicated `TmuxInputEntry` input history surfaced in `tmux/list_agents/response` |
| `daemon/internal/server/tmux_watcher.go` | `TmuxPaneWatcher` — server-level poller that broadcasts `tmux/pane_changed` on pane activity |
| `protocol/message_tmux.go` | Go struct definitions for tmux protocol messages |
| `protocol/message_tmux_notify.go` | Go struct for the `tmux/pane_changed` server-push notification |
| `docs/analysis/tmux-transport-disposed-race.md` | Transport disposed race condition analysis |
| `docs/architecture/data-flow.md` | General WebSocket data flow documentation |
