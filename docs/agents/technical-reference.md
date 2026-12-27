# Solo technical reference for AI agents

Start with the [repository instructions](../../AGENTS.md) and [Solo development skill](../../.agents/skills/solo-dev-base/SKILL.md) before changing this repository. For installation, pairing, agent commands, and automation, use the [usage guide](usage.md).

## Locate the change

Solo runs coding tools on the computer that owns the workspace. Web and mobile clients connect to its daemon directly or through a Relay. One client can manage multiple hosts. Each host owns its sessions, credentials, and schedules.

| Path | Responsibility | Main technologies |
| --- | --- | --- |
| [app](../../app/) | Web, Android, and iOS screens, navigation, connection state and local drafts | Expo 58, React Native 0.88, React 19.3, Expo Router, TypeScript, Zustand, TanStack Query, Unistyles, xterm.js |
| [app-bridge](../../app-bridge/) | Client RPCs, transports, Relay encryption, generated schemas | TypeScript, WebSocket, Zod |
| [packages/highlight](../../packages/highlight/) | Shared syntax highlighting | TypeScript |
| [daemon](../../daemon/) | Host process, coding tools, workspaces, terminals, task queues and session storage | Go, gorilla/websocket, creack/pty, slog |
| [protocol](../../protocol/) | Shared wire types and schema generator | Go, genzod |
| [cli](../../cli/) | Host setup, pairing and agent control | Go, Cobra |
| [usage](../../usage/) | Account usage and quota queries, standalone `solo-usage` command | Go |
| [relay-go](../../relay-go/) | WebSocket routing and connection management | Go |
| [supervisor](../../supervisor/) | Daemon restart, version selection and crash recovery | Go |
| [scripts](../../scripts/) and [deploy](../../deploy/) | Checks, packaging and deployment configuration | Shell, systemd, Docker, Nginx |

The [Go workspace](../../go.work) contains six modules. Use `protocol` for shared wire contracts. Only `daemon` imports `usage` across module boundaries. Run `make generate-ts-schemas` after changing protocol types and review the [generated output](../../app-bridge/src/generated/). See [component contracts](../architecture/components.md) and the [boundary check](../../scripts/check-arch-boundaries.sh).

### Coding providers

| Provider | Integration |
| --- | --- |
| Claude Code | Print mode with stream-json output |
| Codex | `codex exec --json` and native session resume |
| Kimi | Wire over JSON-RPC 2.0 on stdio |
| OpenCode | Server-sent events |
| Pi | JSON stream over stdio |

Enable the mock provider with `SOLO_ENABLE_MOCK_PROVIDER=1` for development and tests. Tmux can detect additional tools in existing panes. Check `solo-cli provider ls` before launching a new agent. [Usage accounts](../configuration.md#use-local-accounts-for-usage) have a separate configuration.

## Build and run

Run commands from the repository root. Use Go 1.26.12, Node.js 22.x (22.13 or newer), npm and Make. Run `npm ci` to install workspaces and apply repository patches. The [Makefile](../../Makefile) defines the build targets.

| Command | Effect |
| --- | --- |
| `make darwin` | Build `solo`, `solo-cli`, `solo-usage`, `solo-relay` and `solo-supervisor` into `output/darwin/` for Apple silicon. |
| `make linux` | Build the daemon, CLI, Relay and supervisor into `output/linux/` for Linux amd64. |
| `make all` | Build both sets of binaries. |
| `make dev-web` | Start Expo Web on [localhost:19000](http://localhost:19000). Use this when the daemon is already running. |
| `make dev-daemon` | Run the existing Darwin daemon binary in the foreground. |
| `make run-daemon` | Build and background the Darwin daemon. Inspect `/tmp/solo-daemon.log` locally. |
| `make dev` | Stop matching development processes, rebuild the Darwin daemon, then start it alongside Expo Web. |
| `make stop` | Stop matching Expo Web and development daemon processes. |
| `make restart` | Rebuild the Darwin binaries, publish a version under `~/.solo/versions/` and restart under the supervisor. |

**Destructive command** — `make stop-all` requests deletion of all agent sessions. Use `make stop` to shut down development processes.

For Android, follow the [mobile build and installation guide](../release/mobile-app.md). Verify the timestamped version on **Settings → About**. For supervised installs, inspect `~/.solo/versions/current` and [daemon supervision](../architecture/daemon-supervision.md) before switching versions.

### Diagram and formula rendering

- Web and Android use the same Mermaid version. After changing Mermaid or KaTeX, run `npm run generate:mermaid-assets -w app` and `npm run generate:katex-assets -w app` and commit any changed bundles.
- Native formulas use MathJax 4 with the TeX SVG font. Keep both packages on matching versions. Run `npm test -w app -- --project unit math-svg.test.ts mermaid-preview-utils.test.ts` to check synchronous layout and version alignment.
- PlantUML runs on each daemon host. Install PlantUML and Graphviz on each Mac with `brew install plantuml graphviz`. Check `plantuml -version` and `dot -V`. If the daemon started before installation, restart it when idle so it detects the renderer.
- Keep React Native packages aligned with Expo using `cd app && npx expo install --check`. After a framework upgrade, verify that a clean `npm ci` applies all patches in [patches](../../patches/).

## Connections and private data

- **Direct connections** use WebSocket on `127.0.0.1:17612` by default. Keep the listener on loopback for local use. Check transport and access controls before exposing it to another network.
- **Relay sessions** use X25519 and XSalsa20-Poly1305 between the app and daemon. The Relay forwards ciphertext and can observe connection metadata. The chosen AI provider may receive code and prompts from the host. See [data flow](../architecture/data-flow.md).
- **Pairing** binds each host to its own identity. Protect pairing offers and `~/.solo/daemon-keypair.json`. To share a Relay, configure each host’s `daemon.relay.endpoint` and client-facing `daemon.relay.publicEndpoint` as needed. Restart the affected daemon and refresh pairing information when the public endpoint changes.
- **Deployment** uses environment-specific settings. Check the target before running `make use-solo-relay` (writes configuration), `make dev-web-relay` (uses preset pairing parameters) or `make deploy-solo-relay` (copies a binary to the remote host and restarts its service). Keep raw `make relay-status` output private. See [deployment](../architecture/deployment.md).

Review [configuration](../configuration.md) before editing files under `~/.solo/`. Preserve unrelated settings.

| Location | Contents |
| --- | --- |
| `config.json` | Daemon and app settings. Set `memory.enabled` to `false` to disable future session memory writes. |
| `memory/sessions/` and `memory/sessions.jsonl` | Per-turn Markdown and the session index. Treat them as private even with [secret redaction](../architecture/session-memory-persistence.md). |
| `usage.json` | Provider settings and references to credentials. |
| `ideas.json` and `schedules.json` | Idea instructions, queue state and results, and separate schedule definitions. Use the app to change them. |

The client can also persist outgoing text and attachment references. When debugging retries, consult [agent message delivery](../architecture/agent-message-delivery.md) or [tmux pane identity and recovery](../architecture/tmux-pane-content-loading.md) before replaying input.

## Verify changes

Run `make ci` for lint, boundary checks, Go and JavaScript tests, schema generation and type checking. For focused checks, use `make lint`, `make test-go`, `make test-app` or `make typecheck`. Review the working tree for generated changes.

The [browser suite](../../.github/workflows/e2e-nightly.yml) runs separately from [regular CI](../../.github/workflows/ci.yml). Run it locally after `npm ci`.

```sh
make build-workspace-deps
cd app
npx playwright install chromium
npm run test:e2e
```

## Further reading

- [Documentation index](../README.md), [feature catalogue](../product/features.md) and [architecture overview](../architecture/README.md)
- [Ideas and the task queue](../product/ideas.md), [Schedule Assistant](../architecture/schedule-assistant.md) and [notifications](../architecture/push-notifications.md)
- [Release process](../release/README.md), [changelog](../../CHANGELOG.md) and [MIT license](../../LICENSE)
