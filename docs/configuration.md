# Configuration — `~/.solo/`

All Solo host-side state lives under `~/.solo/` (override with the `SOLO_HOME` env var).
This page inventories every file and directory there, and documents the two files
you edit by hand: `config.json` (daemon) and `usage.json` (usage providers).

## Directory inventory

| Path | Purpose | Created by | When |
|------|---------|-----------|------|
| `server-id` | Stable daemon identity (random hex) | daemon | auto on first start |
| `solo.pid` | Daemon process ID (removed on clean exit); owned by `solo-supervisor` when the daemon runs supervised | daemon / supervisor | auto on first start |
| `agents/` | Per-agent runtime state | daemon | auto on first start |
| `cli-client-id` | CLI client identity | CLI (`solo onboard`) | auto on pairing |
| `daemon-keypair.json` | E2EE keypair for the daemon | CLI (`solo onboard`) | auto on pairing |
| `config.json` | Daemon configuration (see below) | daemon / you | sparse-saved on first mutation, or manual |
| `loops.json` | Loop definitions | daemon | lazy on first write |
| `schedules.json` | Schedule definitions | daemon | lazy on first write |
| `workspaces.json` | Workspace list | daemon | lazy on first write |
| `projects/` | Per-project state | daemon | lazy on first write |
| `push-tokens.json` | Push notification tokens | daemon | lazy on first write |
| `agent-commands.json` | Agent command presets | daemon | lazy on first write |
| `logs/` | Daemon logs | daemon | lazy on first write |
| `memory/` | Session memory store | daemon | lazy on first write |
| `worktrees/` | Git worktrees managed by Solo | daemon | lazy on first write |
| `versions/` | Daemon version builds (`solo-*` binaries) + `current` pointer file | `make restart` / daemon version-switch handler / supervisor crash fallback | on first publish or switch |
| `supervisor-state.json` | Supervisor spawn-loop state (backoff/fallback/exhausted), relayed in `list_daemon_versions` | supervisor | auto on each spawn-loop state transition |
| `timeline/` | Timeline data (legacy, no longer written) | daemon | legacy |
| `usage.json` | Usage/quota provider credentials (see below) | you | manual (`solo-usage init`) |
| `*.cookie` | Session cookie files referenced from `usage.json` | you | manual |

## `config.json` — daemon configuration

The daemon **reads** `config.json` at startup but never writes defaults to it.
Defaults live in code (`DefaultConfig()` in `daemon/internal/config/config.go`),
so upgrading the daemon improves behavior without touching your file. The file is
only created/updated when a setting is first mutated through the app (sparse save:
only explicitly-set fields are persisted). You can also create it by hand; every
field is optional and omitted fields fall back to the defaults below.

A full-field reference file is available at
[`docs/examples/config.json.example`](examples/config.json.example).

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `daemon.listen` | string | `127.0.0.1:17612` | Listen address: `host:port`, `unix:///path`, or `pipe:///path` |
| `daemon.hostnames` | string[] | `[]` | Extra hostnames the daemon accepts |
| `daemon.mcp.injectIntoAgents` | bool | `false` | Inject Solo's MCP server into agent sessions |
| `daemon.cors.origins` | string[] | `["https://solo.up2ai.top", "http://localhost:19000"]` | Allowed CORS origins |
| `daemon.relay.enabled` | bool | `true` | Connect to the relay for remote access |
| `daemon.relay.endpoint` | string | `relay.solo.sh:443` | Relay control endpoint |
| `daemon.relay.fallbackIP` | string | unset | Optional operator-supplied IP for a named WSS endpoint on port 443. On a DNS error or a 2.5 s primary dial timeout, the daemon retries TCP using this address. The original hostname remains in HTTP and TLS. Changing the endpoint via the environment disables this fallback. Remove or update it when the relay moves. |
| `daemon.relay.publicEndpoint` | string | `relay.solo.sh:443` | Public relay endpoint advertised to clients |
| `daemon.relay.disableControlKeepalive` | bool | `false` | Disable keepalive on the relay control connection |
| `daemon.providers.customModels` | map | `{}` | Extra models per agent provider (key = provider ID); each entry: `id`, `label`, `description`, `isDefault`, `thinkingOptions[]` (`id`/`label`/`isDefault`), `defaultThinkingOptionId` |
| `daemon.providers.providerSettings` | map | `{}` | Per-provider overrides (key = provider ID): `enabled`, `label`, `description` |
| `daemon.llmProviders` | object[] | `[]` | User-configured LLM API providers (used e.g. by the schedule assistant): `id`, `label`, `description`, `enabled`, `baseURL`, `apiKey`, `models[]` (`id`/`label`/`description`/`isDefault`) |
| `daemon.tmuxAgentNames` | string[] | `[]` | Additional tmux agent names, merged with the built-in set (`claude`, `opencode`, `qodercli`, `pi`, `cursor`, `kimi`, `kimi-cli`, `codex`) |
| `daemon.timelineMaxRowsPerAgent` | int | `10000` | Hard upper bound for in-memory timeline rows per agent |
| `app.baseUrl` | string | `https://solo.up2ai.top` | Base URL of the web app |
| `memory.enabled` | bool | `true` | Session-memory persistence (turns written under `~/.solo/memory/`); set `false` to opt out |
| `memory.backend` | string | `file` | Recorder backend (phase 1: `file`) |
| `memory.retention_days` | int | `90` | Hint for pruning older turns |
| `memory.queue_size` | int | `1024` | Capacity of the recorder's internal turn channel |
| `memory.overflow` | string | `block` | Behavior when the queue is full: `block` or `error` |
| `memory.root` | string | `memory` | Directory (relative to `~/.solo`) where sessions are written |
| `memory.redact` | object | all off | Pre-write redaction: `env_files`, `api_keys` (bool), `custom_regexes`, `sensitive_keys` (string[]) |

Most fields can also be set via environment variables (`SOLO_LISTEN`, `PORT`,
`SOLO_RELAY_ENABLED`, `SOLO_RELAY_ENDPOINT`, `SOLO_RELAY_PUBLIC_ENDPOINT`,
`SOLO_RELAY_DISABLE_CONTROL_KEEPALIVE`, `SOLO_CORS_ORIGINS`, `SOLO_HOSTNAMES`,
`SOLO_APP_BASE_URL`, `SOLO_SUPERVISED`, `SOLO_MCP_ENABLED`), which take precedence over the file.
The daemon keeps the file owner-only (`0600`) because it may contain API keys.

## `usage.json` — usage/quota providers

`solo-usage` (and the app's usage dashboards, via the daemon) reads
`~/.solo/usage.json` to fetch plan usage and quota. It is the only config you
must create fully by hand — bootstrap it with:

```sh
solo-usage init            # writes ~/.solo/usage.json (0600), refuses to overwrite
solo-usage init --print    # print the template to stdout
solo-usage init --force    # overwrite an existing file
```

Then edit the file: set `"enabled": false` (or delete the entry) for providers
you don't use, and fill in credentials.

### Placeholder syntax

Every string value supports two placeholder forms, expanded at load time:

- `${VAR}` — replaced by the environment variable `VAR` (kept verbatim when unset).
- `${file:/path}` — replaced by the trimmed contents of the file (leading `~`
  supported; kept verbatim when unreadable). Ideal for rotating secrets like
  session cookies: update the file, no daemon restart needed.

### Provider entries

Common fields per entry: `enabled` (bool), `apiKey` (string),
`endpoint` (optional string), `extra` (optional string map).

| Provider | Auth | Fields | Notes |
|----------|------|--------|-------|
| `codex` | local CLI | `enabled` | Uses the host user's Codex ChatGPT login. Disabled in the starter config |
| `kimi` | API key | `apiKey` (`sk-kimi-xxx`), `endpoint` | `endpoint` defaults to `https://api.kimi.com/coding/v1` |
| `deepseek` | API key | `apiKey` | Platform API key from platform.deepseek.com |
| `qoder` (org mode) | API key | `apiKey` + `extra.organizationId` | Teams OpenAPI, org admin only — see https://docs.qoder.com/zh/account/teams/openapi/usage |
| `qoder` (personal) | local CLI | `extra.auth` set to `qodercli` | Reads the signed-in CLI account's plan and add-on credits through the Qoder SDK |
| `qoder` (legacy) | cookie | `extra.cookie` | Browser session from qoder.com, takes precedence over org mode |
| `xiaomimimo` | Token Plan | `apiKey` | A `tp-` key for the mainland China Token Plan API, e.g. `${MIMO_TOKEN_PLAN_KEY}` |
| `xiaomimimo` | MiMo Code | `extra.auth` set to `mimocode` | Reuses MiMo Code's Xiaomi Token Plan key |
| `xiaomimimo` (legacy) | cookie | `extra.cookie` | Browser session from platform.xiaomimimo.com |

### Use local accounts for Usage

Configure these entries on the **daemon host**. Web and Android receive the
quota snapshots. Neither client needs a copy of the credentials.

For Qoder, install Node.js 18+ and sign in to `qodercli` as the OS user running
Solo. Make `node` available on the daemon's PATH. Solo looks for `qodercli` on
PATH and then in `~/.local/bin`. Install the optional SDK once on macOS or Linux.

```sh
qodercli status
npm install --prefix "$HOME/.solo/qoder-sdk" --ignore-scripts --no-save @qoder-ai/qoder-agent-sdk@1.0.63
```

For Codex, check `codex login status` on the daemon host. Sign in with ChatGPT
if needed. The daemon must be able to find `codex` on PATH or in
`~/.local/bin`. An explicit `CODEX_HOME` must be an absolute path.

Add or replace the desired entries in `~/.solo/usage.json`, keeping any
other providers.

```json
{
  "providers": {
    "codex": { "enabled": true },
    "qoder": { "enabled": true, "extra": { "auth": "qodercli" } },
    "xiaomimimo": { "enabled": true, "extra": { "auth": "mimocode" } }
  }
}
```

Verify with `solo-usage fetch --provider codex,qoder,xiaomimimo` or refresh Usage.
Solo reloads the config on forced refresh and when the 60-second cache expires
on the next request. An explicit `extra.auth` selects only that source. A login
failure never silently switches the displayed account.

- Codex uses the local [app-server](https://developers.openai.com/codex/app-server/)
  over stdio. Solo calls `account/rateLimits/read` without starting a conversation
  or reading the CLI credentials. Usage shows only reported windows, with used
  and remaining percentages and a countdown when the reset time is available.
- Qoder uses the [SDK account quota API](https://docs.qoder.com/zh/cli/sdk/cost-usage)
  with the local CLI login. It sends no prompt. If the CLI session expires,
  sign in again. A slow first query can exceed the daemon's 15-second deadline.
  Retry the refresh after checking `qodercli status`. The standalone CLI allows 30 seconds.
- Solo reads `xiaomi.key` from MiMo Code's `${XDG_DATA_HOME}/mimocode/auth.json`
  (default `~/.local/share/mimocode/auth.json`). The next lookup picks up key
  rotation. To share a key from another client, set `apiKey` to
  `${MIMO_TOKEN_PLAN_KEY}` or `${file:~/.solo/mimo.key}` and remove `extra.auth`.
  The [official Token Plan endpoint](https://mimo.mi.com/docs/zh-CN/api/asset/credits-get)
  requires a `tp-` key. Solo sends it only to `token-plan-cn.xiaomimimo.com`,
  rejects endpoint overrides and redirects, and uses the API's UTC billing period.

### Legacy cookie refresh workflow

Browser session cookies expire. Keep them in files and reference them with
`${file:...}` so refreshing is a single command — the new value is picked up on
the next load, no config edit or restart needed:

```sh
# copy the Cookie header value from the browser's devtools, then:
pbpaste > ~/.solo/xiaomimimo.cookie
```

A `401` from a cookie-based provider means the session expired — re-copy the
cookie from the browser and repeat the command above.
