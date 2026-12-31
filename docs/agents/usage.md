# Solo usage guide for AI agents

Use this guide to operate Solo for a user. For code changes, read the [repository instructions](../../AGENTS.md) and [technical reference](technical-reference.md).

## Start with the requested host

1. Identify the computer, project directory, and intended action. A saved draft, an immediate prompt, and a recurring job have different effects. Preserve the user’s choice.
2. On an existing installation, inspect the daemon and available providers. The CLI defaults to the local daemon. Run these checks on the selected host, in the intended workspace.
3. Reuse the matching session when continuing a conversation. If the daemon is unavailable, check the connection and process state before starting another instance.

```sh
solo-cli daemon status
solo-cli provider ls
solo-cli agent ls --cwd "$PWD" --json
```

Keep pairing links, QR codes, credentials, and private conversation content out of logs and reports. Summarize the host, directory, session or task ID, and observed result.

## First-time setup

### Start a host and open the web app

Run these commands from the repository root on **Apple silicon**. Use Go 1.26.12 or later, Node.js 22.x (22.13 or later), npm, and Make. Install and sign in to at least one supported coding CLI as the user who will run the daemon.

```sh
npm ci
make darwin
export PATH="$PWD/output/darwin:$PATH"
solo-cli onboard
make dev-web
```

`solo-cli onboard` starts the daemon if needed and prints pairing instructions when Relay is enabled. Keep the pairing link and QR code private. Open [localhost:19000](http://localhost:19000) on the same computer. The web app checks for a local daemon at `127.0.0.1:17612` by default. For Linux builds and other ways to start Solo, see [build targets](technical-reference.md#build-and-run).

Open **Projects** on a host card, choose a workspace, and start an agent. Solo supports **Claude Code, Codex, Kimi, OpenCode, and Pi**. Run `solo-cli provider ls` to check what the daemon can use. Install tmux on the host if you also want to control terminal sessions.

### Recover a Codex session after a model change

Run `solo-cli provider models codex` on the host to see the models offered by the signed-in Codex CLI. Solo queries `model/list` without starting a turn. When the CLI cannot return a catalog, **Codex default** lets the CLI choose its own model.

If a saved model is missing from the catalog, the session keeps its original model ID and shows **Select model**. Open **Details** above the message box to read the full error. Choose an available model in the same session. Solo saves the selection for the next turn and across host restarts. Changing the model does not resend the failed message.

When you reopen a retained Codex session after a host restart, Solo reads up to 1,000 recent turns from the local Codex CLI. This restores user and assistant text, including repeated prompts and failed attempts, without resending anything. Tool output, reasoning and attachments are omitted. Large histories may show only the most recent pages. Recovery requires the saved thread and a CLI that supports `thread/turns/list`. Ephemeral sessions have no saved history.

### Connect Android or another computer

1. On the host, run `solo-cli daemon pair` to display the pairing code again. This requires Relay to be enabled.
2. In [Solo for Android](../release/mobile-app.md), choose **Scan QR code** or **Paste pairing link**. A paired phone using Relay can also [approve a browser sign-in](../design/web-qr-login.md).
3. To add another computer, start its daemon and pair it separately. Hosts can share a Relay endpoint. Each host keeps its own projects, credentials, and task queue.

For a direct connection, use an address the client can reach. On a phone, `localhost` refers to the phone. See [connection settings](../configuration.md) and the [deployment guide](../architecture/deployment.md) for host and Relay configuration.

## Run or continue an agent from the CLI

For a new task, select an installed provider and pass the absolute workspace path. This example starts a real session and may use provider quota.

```sh
solo-cli agent run --provider codex --cwd "$PWD" --detach 'Review the parser tests and list uncovered edge cases. Leave the files unchanged.'
```

Use the returned ID for follow-up actions. Replace `<id>` in each command. Inspect the session before sending a follow-up or stopping a run.

| Action | Command |
| --- | --- |
| Inspect the session | `solo-cli agent inspect <id> --json` |
| Read the activity timeline | `solo-cli agent logs <id>` |
| Continue the conversation | `solo-cli agent send <id> "<message>"` |
| Wait for a result | `solo-cli agent wait <id>` |
| Stop the current run | `solo-cli agent stop <id>` |

Check `solo-cli agent --help` and `solo-cli loop --help` for the installed version. Use the Web or Android UI for Ideas and Tasks.

## Navigate Web and Android

On **Home**, **Continue** reopens the last workspace when it is available. Host cards show the computer’s hostname or your saved alias. Select a host name to manage its connections.

On **Projects**, **Recent**, **Inbox**, **Tmux**, **Usage**, **Loops** and **Schedules**, tap the host name under the title to switch computers and stay in the same tool. **Inbox**, **Tmux** and **Usage** also offer **All hosts**. Switching hosts clears the project directory filter in Tmux.

| Where to go | What you can do |
| --- | --- |
| [Agent Center](../product/agent-center.md) | Find managed sessions, tmux tools and standalone agent processes across hosts. Use `solo-cli agent discover --json` for one host. |
| **Inbox** | Find approvals, failed runs, running agents, and new replies across hosts or on one computer. |
| **Usage** | Compare reported quotas, balances, and reset times. Cached results remain visible during reconnects. |
| **Ideas** | Capture instructions, run once for a result, or schedule future work. |
| **Tasks** | See running, waiting and scheduled work across hosts. Open a task to inspect results, stop a run or edit its plan. |
| **Projects** and **Recent** | Open a project, expand its workspaces, or return to a recent session. Projects and the sidebar share the same list and ordering. |
| **Tmux** | Control live panes on the selected host. |

On Android, the menu opens the host sidebar. Press Back to close it in place. On the web, press **Cmd/Ctrl + K** to find an approval, tab, agent, project, or tmux session.

### Messages, approvals, and changes

- If a message is **Unconfirmed**, reconnect and check its receipt or read the conversation before retrying. Solo checks supported hosts without resending the prompt. A receipt confirms that the host accepted the message. [Message delivery and recovery](../architecture/agent-message-delivery.md) explains queued, paused, and interrupted turns.
- Review the host and requested operation before approving. If the result is unclear, use **Check status**. Android has separate approval, error, and completion notifications under **Settings → General → Notifications**. Completion previews are off by default. [Notification settings](../architecture/push-notifications.md)
- **Review changes** opens the workspace diff, which may include your own edits. Check test results separately. From a Markdown preview, use **Draft** to edit a prompt or **Start in tmux…** to inspect the command and directory. The default **Reference** mode leaves the prompt unsent.

**Reconnection.** Solo retries immediately, stays quiet for three seconds, then shows a reconnecting indicator. The offline warning requires both 15 seconds without a connection and at least three failed probe rounds. Direct and Relay failures in the same round count once. Returning to the foreground, changing networks, or selecting **Retry** starts a fresh check.

### Preview an HTML page

Open a workspace file ending in `.html` or `.htm`. **Source** shows the original text. Large files use a scrolling plain-text view with line numbers. **Stop preview** closes the renderer while keeping the tab open. Use **Reload preview** to start again. Update both the app and the Solo host for this feature.

- Use **Workspace actions → Preview local server** to inspect an HTTP server running on the paired host. Enter `5173` or `http://localhost:3000/docs`. Solo reads the page from the host's IPv4 loopback interface over the existing session. This also works through the relay. There is no need to expose the port on your network.
- **Live** checks for changes about every 3.5 seconds while the preview is active. Select **Live** to pause or **Paused** to resume. Unsaved changes in the rendered page may be lost on refresh.
- Scripts start disabled. Use **JS off → Run scripts** only for a trusted project. This enables scripts for the current preview and subsequent updates. **Console** shows page messages, runtime errors and missing resource warnings. Disable scripts or close the preview to stop execution.
- Local images, stylesheets and fonts must be inside the workspace. Hidden paths, symbolic links, external assets and redirects are blocked. The snapshot is limited to 96 files, 8 MiB of input, 8 MiB of rendered markup and 100,000 elements. Very large pages can still be inspected with **Source** up to the input size limit.
- Server previews support HTML, static resources and bundled JavaScript modules served by the chosen port. Solo issues GET requests only. Login cookies, API calls from the page, WebSockets, hot module replacement and arbitrary remote URLs are not supported. **Live** reloads the snapshot when it changes.

### Tmux dashboard

**Agents** shows detected coding tools. **Other Panes** lists shells, editors, and other processes. Each tab keeps its own search and filters. Tap a pane to open the interactive xterm console. Tap **Aa** to open the text reader for selection, long output or Pi transcript paging. **History** lists detected agent launch commands across the host, even when you opened Tmux from a project. Review the host and command before choosing **Run** to start a new session.

Tap a display mode at the top of the terminal. Solo highlights the active mode and remembers your choice for that pane on this device.

| Mode | When to use it |
|---|---|
| **Wrap** (换行) | Read long lines at the original font size. Phones start here. |
| **1:1** (原宽) | Scroll sideways through tables, code and full-screen tools. Switching back restores the horizontal position. |
| **Fit** (缩放) | See the full width at once. Larger screens start here. |

Switching modes keeps your draft and leaves the host window size unchanged. On hosts with live cursor support, Solo follows the line you were reading across display modes and rotation. Tap **Jump to latest output** to return to the bottom.

Solo checks the pane identity before restoring an input draft or sending text. If you see **Delivery unknown**, inspect the pane before choosing **I checked** and deciding whether to resend. [Tmux controls and recovery](../architecture/tmux-pane-content-loading.md)

#### Type in the terminal

On an updated host, tap the live terminal or choose an input mode on the bottom bar. Drag to review output without opening the keyboard. If you are reading history, return to the latest output first. Use **•••** for shortcuts, command history, older output and the text reader.

| Input | How to use it |
| --- | --- |
| **Terminal** | Type directly into the foreground program. Each key goes to the host. This is the default for shells and editors. |
| **Compose** | Edit a local draft by the cursor. Press Return for a new line and tap the arrow to submit. This is the default for detected coding agents and saved drafts. |
| **✦ AI** | Enter a goal and tap **✦ AI** in the editor. To analyze an existing draft, tap **✦ AI** on the bar. Hold the button for settings. |

The editor moves to the bottom of the console if the cursor is hidden, outside the viewport or too close to the right edge. Hide the keyboard to return to browsing. Clipboard pastes in Terminal open a draft for inspection. Confirm multi-line submissions carefully because some programs can execute each line individually.

When Solo detects a sensitive prompt it hides the draft and AI controls. Use Terminal for private input. Detection is best effort. Avoid leaving credentials in drafts or sending them for analysis. Hosts without grid support retain the separate input box.

#### AI terminal assistant

In the text reader and on older hosts with AI support, the keyboard mode below controls Enter. In the inline editor Return adds a line. The arrow sends the text directly, and the AI button uses the chosen review policy.

| Keyboard mode | What Enter does |
| --- | --- |
| **Direct** | Sends the original text. Tap **✦ AI** for a one-off plan. |
| **Assist** | Shows a preview before each change to a pane. |
| **Auto** (default) | Can execute a small set of recognized local actions, such as `pwd`, listing files, checking Git status, paging supported screens or continuing an idle agent. Model-proposed input always requires review. |

With **Local rules only**, no model receives terminal context. Try “查看当前目录” in a shell, “停止” or “继续” with an agent, or “切到 Codex”. When multiple panes match, use an explicit target such as “切到 %3”. A switch changes tmux selection. Use **Open pane** on the receipt to view the destination in Solo.

For free-form goals, a new device uses the host’s configured local model when available. Otherwise it starts with **Local rules only**. An explicit device choice takes priority, including **Local rules only**. Pick a model in **Choose model**. If the list is empty, tap **Configure providers** to add or enable a model on the pane’s host, then return to the pane. Selecting a model saves it for that host on this device and keeps the draft. Tap **✦ AI** to submit the draft. To change the model or return to **Local rules only**, hold **✦ AI** or tap the model selector while editing an AI request.

Selecting a model permits sending the instruction, filtered recent terminal output, pane IDs, window numbers, program names and recent action labels to the selected provider. Filtering can miss sensitive data. Keep local rules selected on sensitive panes. Suggestions are generated locally and only run when tapped. To re-enable the assistant or set the mode, context limit, step limit and suggestion preference, open **Settings**, choose the host, then tap **AI Terminal Assistant**.

To set a host default for the terminal assistant, add the following block under `daemon` in `$SOLO_HOME/config.json` and restart the host. Keep existing daemon settings. This example uses a locally loaded LM Studio model and an optional Pi backup. Schedule and other LLM provider settings stay independent.

```json
{
  "tmuxAssistant": {
    "localURL": "http://127.0.0.1:1234/v1",
    "localModel": "qwen4-35b-a3b-splash",
    "reasoningEffort": "high",
    "piBackupProvider": "kimi-coding",
    "piBackupModel": "k3.2-flash"
  }
}
```

Use a literal loopback IP for the local HTTP endpoint. The backup uses the host’s Pi login. If the local request fails to connect or complete, **Use … once** lets you send the current draft and pane context to the backup for one request. The next request uses the local model again. To omit the backup, leave out both `piBackup` fields.

For a single message to the current agent, check the recipient and text, then tap **Send & Enter** once. Any risk warning appears on that same preview. **Edit** creates a new preview. Once tmux accepts the message, the preview closes automatically. A short notification confirms delivery and **History** keeps the event.

For example, ask “运行测试，如果失败，把错误发给 Codex 帮我修复”. Review the proposed command and its destination. Commands run in a separate `sh` process in the current directory, so directory and environment changes do not persist in the interactive shell. If the command fails, review the filtered output and target agent before sending. Permission choices, unrecognized shell commands, output forwarding and other high-risk steps in a workflow require a second confirmation. Approvals expire after five minutes.

The preview names the verified recipient of the current step and shows the exact message or command separately. Use **Show details** to check the tmux session, pane ID and process ID before confirming. Opening details never sends input. Later steps show the known destination until Solo verifies the foreground program.

**Take over** stops the remaining automation. It does not interrupt a command already running. Use the terminal controls to interrupt the process if needed. **Delivered** confirms that tmux accepted the input. **Succeeded** confirms an observed exit code of zero or a matched output condition. If the result is unknown, inspect the pane before retrying. Reopen the same pane to resume a pending review or inspect a result that needs attention. Under **History**, use **Clear history** once the job has stopped.

## Automation

| Goal | Choose | How it works |
| --- | --- | --- |
| Get a result from a saved idea now | **Ideas → Run once** | Confirm the host, project and agent. Read the summary on the idea and expand **View result** for the saved output. |
| Run once overnight or repeat when quota allows | **Ideas → Schedule** | Pick a start window and a minimum remaining quota for Kimi or Codex. |
| Run immediately or on a timer | **Tasks → New** | Choose Now, a calendar schedule, local Cron or an interval in minutes. **Describe schedule** opens the optional [Schedule Assistant](../architecture/schedule-assistant.md). |
| Fix a failing build | **Verify & retry** | Provide a trusted command such as `make ci` or review instructions for a fresh agent. Choose the total attempts and timeout. |

Use a path on the selected host in **Add a project** and task forms. The daemon expands `~` and `~/code/project` against its own home directory. Select an existing directory.

**Run once** creates a new interactive Agent session on the selected host after the project and quota checks pass. It waits up to one hour for admission. Keep Ideas open to enter the conversation when it starts, or select **Open agent** from Ideas or Tasks to view progress and handle permissions. The host stores the first reply in **Run history**. Reopen that session to continue without resubmitting the task. **Run again** creates a fresh session and may repeat side effects.

The first turn uses the normal Agent time limit. **Advanced options → First turn timeout** can set a shorter deadline. Unattended permissions, verification commands and scheduled deadlines do not carry over. Codex retains its native thread on the host. When using the bridge, require the host capability `ideaAgentSessions` and send `action=plan` with `repeat=now` and `agentSession=true`. The run's `agentId` identifies the conversation on that host. A saved offline draft requires explicit confirmation after reconnecting.

### Android offline workflow

Open **Ideas** for a paired host to work with its cached list. **Continue editing** restores a local draft. Saving, editing or deleting an idea updates the device first. Solo syncs pending changes when the app is in the foreground and the host connects, including on the next launch. Check **Pending sync**, **Retry sync** or any conflict before relying on the host copy. **Save as a new idea** preserves both versions without copying the schedule. Removing a host clears its local drafts and unsynced changes. Web writes require a live connection.

Treat offline **Tasks** rows as cached summaries. **Save draft on device** stores a schedule locally. Reconnect, review the host and start window, then explicitly choose **Add to queue** or **Save schedule**. Task controls require a live connection. The host may still execute the previous instructions until a change syncs.

### Queue an overnight review

1. Open **Usage** on the intended host. Check that usage reporting and the coding CLI refer to the same account.
2. In **Ideas → New**, enter instructions such as “Review the parser tests and list uncovered edge cases. Leave the files unchanged.” **Save idea** stores a draft without starting an agent.
3. Choose **Schedule**, select the project directory, then choose tomorrow, **Once**, **00:00–08:00**, and **Auto**. Select **Add to queue**. For recurring work choose **Daily**, **Weekdays**, or **Weekly**.
4. Check **Tasks → select the task → Run history** for the actual provider, elapsed time, **What ran** and **Result summary**. **Task** shows a launch-time instruction excerpt if the agent omitted its activity report. Open **Show details** to inspect timing, the working directory and retained output. For **No result**, verify the project and CLI login before scheduling another run.
5. **Edit** changes instructions for the next run and updates a title derived from the first nonblank line while preserving the schedule, pause state, and history. Wait for a running task to finish before editing it.

Choose **Edit schedule** to change the project, cadence or execution settings. **Cancel schedule** keeps the idea and its history. **Stop run** interrupts only the current run. Check the working tree for partial changes before retrying.

For **Verify & retry**, Solo runs a command in Bash as the host user, outside the agent sandbox. Only enter commands you trust. Diagnostics from a failed check go to the next worker. A separate agent review uses another turn on the selected provider. A reviewer is instructed to avoid edits. That instruction is not a filesystem restriction. Only an explicit failed check or negative verdict triggers another attempt. Open **Show details** for each attempt and its verification result.

The window controls when a run can **start**. Solo saves the time zone shown in the form. The host must be awake and its daemon running to start work. The phone and browser can disconnect. Upgraded hosts share four concurrent slots across Ideas, schedules and loops by default, with a limit of two each for Kimi and Codex. One automated writer may run per working directory. Solo keeps the Kimi session open for declared background work and saves the final reply after the notifications arrive. Use **Stop run** to cancel just that run.

On macOS and Linux hosts advertising `taskRecovery`, unattended tasks default to both options below. An explicit `false` overrides the default.

- **Catch up once** (`catchUp`) keeps only the latest missed daily, weekday, weekly, cron or interval occurrence eligible until the next scheduled start. Unstarted one-time and immediate tasks wait until admitted or canceled. To enforce the original start window, choose **Skip**. Quota and project checks still apply.
- **Keep running** (`keepRunning`) lets a separate process complete the task, including verification and authorized retries, while the service is down. Restarting Solo restores the same run or collects its saved report. Choose **Interrupt** to tie the run to the service lifetime.

Legacy cron and interval schedules retain a pending trigger across restarts. Missed triggers coalesce into one run. Expiration, pause and maximum runs still apply. New-agent and provider targets and Loop instances continue in independent processes. Interactive sessions and schedules targeting an existing agent depend on the original session. If the service loses that session or a computer shutdown kills the worker, review any partial changes before retrying. The scheduler never resends an interrupted invocation automatically.

Hosts advertising `taskScheduler` support **Advanced options → Queue priority** and **Choose prerequisites**. **Tasks → Execution history** shows progress and saved results in pages of 25. A missing heartbeat or delayed provider event raises a warning without ending the run. After a worker crash, Solo can reuse durable replies to continue from a safe checkpoint. See [task scheduling and migration](../product/task-scheduler.md) and [optional standby hosts](../product/standby.md).

Scheduled tasks have no total time limit by default on updated hosts. In **Advanced options → Total timeout**, choose a limit of up to 120 minutes across all attempts or select **Host default** to clear it. Older hosts may apply a five-minute limit. Each verification command has a separate 30-minute limit. Kimi and Codex recheck the start window and quota before each additional agent call.

Existing schedules and loops appear in **Tasks** with their original identifiers, targets and history. Schedules created with **Describe schedule** use the classic scheduler. Its UTC cron expressions and provider settings stay intact. Use **New** or **Ideas → Schedule** for quota checks and verification. Avoid creating a second schedule for the same work.

On a `taskControl` host, open **Tasks → Manage** to inspect reservations, pause new dispatches, drain active work or launch an explicitly configured workflow. A local pause may still need confirmation from the standby coordinator. **Execution history → Preflight** checks local settings without starting an agent or running verification. **Retry safely** requires evidence that the previous attempt did not submit work. **Run now** queues an additional execution that may repeat side effects.

**Auto** defaults to Kimi and Codex. It filters metered providers by the lowest remaining quota window, with a **20%** threshold by default. Eligible providers are ranked using quota, recent outcomes, configured suitability, capacity and run duration. The selected account stays fixed throughout the run. If several windows block a provider, Solo checks it again after the last blocking window is expected to reset. Auto checks the earliest candidate that could recover. Missing readings or reset times trigger a five-minute fallback. The start window still applies.

By default, each active task on a provider reduces the remaining quota used for admission by five percentage points. A task waiting only on this estimate can be reconsidered as soon as the other task ends. Adjust `quotaEstimatePct` per provider in [scheduler.json](../product/task-scheduler.md). Estimates cannot cap actual spending. See [Ideas and Tasks](../product/ideas.md) for missed windows and interrupted runs.

For Kimi tasks, sign in with `kimi login` on the execution host. Solo starts a fresh `kimi acp` session. It uses the CLI's default model and thinking effort unless you set them under **Advanced options**. In `yolo` mode routine commands and file edits can proceed automatically. A request for manual permission fails the run. Check for partial work before retrying. Set `KIMI_CODE_PATH` to an absolute executable path if the daemon cannot find Kimi Code. See [Kimi scheduling](../product/ideas.md#kimi-code-定时执行) for lookup order and legacy hosts.

### Usage tracking

On the first visit, each host can show ready provider cards while slower providers are still loading. Wait for the refresh indicator to stop before checking for missing providers. Older hosts return the whole list at once. During a refresh, existing cards stay visible until the host returns a complete list.

While visible, **Usage** refreshes every minute and after a reset, a task completion or a host reconnect. The dashboard and scheduler share provider readings for up to one minute. The dashboard shows the provider's measured usage, without subtracting scheduling estimates.

To rearrange cards, hold the grip beside a provider name and drag it up or down. On a grid or a dashboard with several hosts, open **Edit** (排序) and select the host first. **Pin** keeps a provider above the others. Drag within the pinned or unpinned group to order it. **Hide** moves the card to the hidden list. The host keeps collecting usage for hidden providers.

The app saves these choices on this device for each host. The dashboard and the host's Usage page share them. Choose **Edit → Show** to bring back one card or **Reset order and show all** to remove pins and restore Codex, Kimi, DeepSeek, Qoder and Xiaomi MiMo in that order, followed by other configured providers. If every card is hidden, **Manage cards** opens the same editor.

The commands below use `solo-usage`, which ships in the Darwin build. If `~/.solo/usage.json` already exists, preserve its entries. Otherwise, preview the starter file with `solo-usage init --print` and create it with `solo-usage init`. Enable the required providers on the host. Check the result with `solo-usage fetch --json`.

| Usage provider | Account or credential on the host |
| --- | --- |
| Codex | The Codex CLI’s ChatGPT login |
| Kimi, DeepSeek | The corresponding provider’s API key |
| Qoder | A signed-in `qodercli` and the Qoder SDK, or organization credentials |
| Xiaomi MiMo | A Token Plan key or the key used by MiMo Code |

Usage providers and coding agents are configured separately. The [Usage configuration guide](../configuration.md#use-local-accounts-for-usage) covers local logins, the optional SDK, and key rotation. You can reference secrets with `${VAR}` or `${file:/path}` in the configuration.
