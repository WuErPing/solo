# Data Flow Documentation

## Network Topology

All remote traffic flows through the Nginx reverse proxy to the Relay, which bridges client connections to the user's Daemon:

```
Client Layer (Web / Mobile / CLI)
        │  App-Bridge (TypeScript), WebSocket + optional E2EE
        ▼
┌─────────────────────────────────────────┐
│  Nginx (Reverse Proxy)                  │
│  solo.up2ai.top:443                     │
│  - SSL termination (Let's Encrypt)      │
│  - Reverse proxy to localhost:8081      │
└───────────────────┬─────────────────────┘
                    │  WebSocket (localhost:8081)
                    ▼
┌─────────────────────────────────────────┐
│  Solo Relay Server (Go)                 │
│  0.0.0.0:8081                           │
│  - Control socket / Data socket         │
│  - Session management & message routing │
└───────────────────┬─────────────────────┘
                    │  WebSocket
                    ▼
┌─────────────────────────────────────────┐
│  Solo Daemon (Go, user machine)         │
│  127.0.0.1:17612                        │
│  - Agent / Workspace / Terminal         │
│  - Relay Client (control + data conns)  │
└─────────────────────────────────────────┘
```

Key points:

- **App → Nginx**: WSS (WebSocket over TLS) on port 443.
- **Nginx → Relay**: plain WS on `localhost:8081`; the Relay binds to `0.0.0.0:8081`, but the cloud security group blocks public inbound on 8081, so it is only reachable through Nginx.
- **Daemon → Relay**: the Daemon dials out over WSS (port 443) via its Relay Client, so it works behind NAT.

For server details, Nginx/systemd configuration, and port access control, see [Deployment Architecture](deployment.md).

## WebSocket Message Flow

### Connection Establishment

```
Client                              Relay                              Daemon
  │                                  │                                  │
  │  1. WebSocket connection          │                                  │
  │─────────────────────────────────►│                                  │
  │                                  │                                  │
  │                                  │  2. Validate parameters           │
  │                                  │  (serverId, role, connectionId)   │
  │                                  │                                  │
  │  3. Connection confirmation       │                                  │
  │◄─────────────────────────────────│                                  │
  │                                  │                                  │
  │                                  │  4. If Server role                │
  │                                  │     wait for Client connection    │
  │                                  │                                  │
  │                                  │  5. If Client role                │
  │                                  │     match to Server session       │
  │                                  │                                  │
  │                                  │  6. Establish data channel        │
  │                                  │◄────────────────────────────────►│
```

### Message Transmission

```
┌─────────┐     ┌─────────────┐     ┌─────────┐
│  Client │◄───►│    Relay    │◄───►│  Daemon │
│         │     │             │     │         │
└────┬────┘     └──────┬──────┘     └────┬────┘
     │                 │                 │
     │  1. Send(msg)   │                 │
     │────────────────►│                 │
     │                 │  2. Forward     │
     │                 │────────────────►│
     │                 │                 │
     │                 │  3. Process     │
     │                 │                 │
     │                 │  4. Response    │
     │                 │◄────────────────│
     │                 │                 │
     │  5. Receive     │                 │
     │◄────────────────│                 │
```

## Message Types

### Control Messages

**Direction**: Daemon ↔ Relay

| Message | Description |
|---------|-------------|
| `ping` | Heartbeat keepalive (daemon-initiated, every 10s) |
| `pong` | Heartbeat response (carries `ts` for RTT measurement) |
| `sync` | Relay → Daemon: full list of connected `connectionIds` (sent on control connect and for reconciliation) |
| `connected` | Relay → Daemon: a client is waiting on this `connectionId`; the daemon dials a data socket for it |
| `disconnected` | Relay → Daemon: the client went away; the daemon closes the matching data connection |

### Data Messages

**Direction**: Client ↔ Daemon (via Relay)

| Message | Description |
|---------|-------------|
| `session` | Envelope wrapping one granular RPC message (`{"type":"session","message":{...}}`, e.g. `create_agent`, `schedule/assist`, `tmux/list_agents`); each request is correlated by `requestId` and answered with a `<type>/response` message |
| `hello` | Client → Daemon handshake right after connect (`clientId`, `clientType`, `protocolVersion`) |
| `ping` / `pong` | Application-level heartbeat / latency probe |
| `e2ee_hello` / `e2ee_ready` | E2EE key-exchange handshake (see [End-to-End Encryption (E2EE) Flow](#end-to-end-encryption-e2ee-flow)); all subsequent `session` traffic is ciphertext |

### Protocol Constants

Defined in `protocol/protocol.go`; these govern the handshake and session lifecycle below:

```go
const (
    WSProtocolVersion        = 2
    HelloTimeoutMs           = 15000
    SessionDisconnectGraceMs = 90000

    WSEndpoint           = "/ws"
    RelayProtocolVersion = "2"
)
```

## Session Lifecycle

### 1. Create Session

```
Client          Relay           Daemon
  │              │               │
  │── connect ──►│               │
  │◄─ connected ─│               │
  │              │── connected ─►│
  │              │               │
  │              │◄── data conn ─│  (same connectionId)
```

### 2. Data Transmission

```
Client          Relay           Daemon
  │              │               │
  │── message ──►│── forward ───►│
  │              │               │
  │◄─ response ──│◄── result ────│
```

### 3. Close Session

```
Client          Relay           Daemon
  │              │               │
  │── close ────►│               │
  │              │─ disconnected ►│
  │              │               │── close data conn
```

## End-to-End Encryption (E2EE) Flow

### Key Exchange

This flow applies to the app’s encrypted Relay connection after scanning the [host pairing code](#pairing-link-flow). The phone gets the daemon’s persistent public key from the pairing offer. The [client](../../app-bridge/src/relay/encrypted-channel.ts) creates a fresh key pair for each connection. The [daemon](../../daemon/internal/relayclient/e2ee.go) uses its existing private key.

```text
Phone                         Relay                     Host daemon
  |                             |                             |
  |                             |<--- outbound connection ----|
  |---- connect by serverId --->|                             |
  |                             |<--- outbound data socket ---|
  |---- e2ee_hello ------------>|---- client public key ----->|
  |                             |                             |
  |     Derive a session key    |    Derive the same key      |
  |     using host public key   |    using client public key  |
  |     and phone private key   |    and host private key     |
  |                             |                             |
  |<--- e2ee_ready -------------|<--- e2ee_ready -------------|
  |<===== authenticated and encrypted session messages ======>|
```

Both endpoints use NaCl box with X25519 and XSalsa20-Poly1305. The private keys and the shared session key stay at the endpoints. The handshake and routing information are visible to Relay. Each endpoint checks the integrity of encrypted messages before delivering their contents to the application.

### Encrypted Transmission

```
Client                      Relay                      Daemon
  │                          │                          │
  │  1. Encrypt message      │                          │
  │     (XSalsa20-Poly1305)  │                          │
  │                          │                          │
  │── ciphertext ───────────►│── forward ──────────────►│
  │                          │                          │
  │                          │                          │  2. Decrypt message
  │                          │                          │
  │                          │                          │  3. Process request
  │                          │                          │
  │                          │                          │  4. Encrypt response
  │                          │                          │
  │◄── ciphertext ──────────│◄── forward ──────────────│
  │                          │                          │
  │  5. Decrypt response     │                          │
```

## Pairing Link Flow

The pairing offer tells the app which Relay to contact, which host to reach and which public key to use. This flow covers **scanning a host’s code**. A paired phone can also [approve a browser sign-in](../design/web-qr-login.md) through a separate flow.

### Generation

Run `solo-cli daemon pair` on the trusted host. The [CLI](../../cli/cmd/daemon_pair.go) displays a QR code and the corresponding link. It encodes the following [offer](../../app-bridge/src/shared/connection-offer.ts) as Base64URL in the `#offer=` fragment. The placeholders below are illustrative.

```json
{
  "v": 2,
  "serverId": "<host-id>",
  "daemonPublicKeyB64": "<base64-encoded-host-public-key>",
  "relay": { "endpoint": "relay.example.com:443" }
}
```

### Usage Sequence

1. The [app](../../app/src/runtime/host-runtime.ts) reads the offer from the QR code or pasted link and saves the Relay address and host public key with the host profile.
2. The [host service](../../daemon/internal/relayclient/client.go) connects out to Relay. When the phone connects, Relay assigns a connection ID and the daemon opens the corresponding outbound data connection. No public inbound port is required on the host.
3. The phone and daemon perform the [key exchange](#key-exchange). The phone encrypts each request before it reaches Relay. Relay routes the encrypted payload by host and connection ID.
4. The daemon verifies and decrypts the message before handling it. It encrypts the response and sends it back through Relay. The phone verifies and decrypts the response.

### Security

- **Trust the source of the code.** Scan only a code displayed by the intended host. Keep the QR code and link private. Base64URL is reversible, and the offer contains the information needed to initiate a connection. The host ID serves as a routing identifier. Trust in the host’s public key comes from the pairing offer.
- **Keep the host key local.** The [pairing code generator](../../cli/internal/client/pairing.go) reads or creates `~/.solo/daemon-keypair.json`. The private key stays on the host. The [daemon](../../daemon/internal/server/daemon.go) loads the key pair at startup. If it logs `daemon keypair not found, E2EE disabled`, restore or generate the key pair and restart the daemon before relying on encryption. Refresh pairing on clients if the public key changed.
- **Distinguish transport and session encryption.** The app and daemon select WSS for Relay port 443. Session encryption protects the payload across Relay even where TLS terminates. Relay can still see routing IDs and connection activity. Direct connections use a separate transport, and a host’s calls to an AI provider are outside this session.

See [deployment settings](deployment.md#pairing-link-配置) for the public Relay endpoint and `app.baseUrl`.

## Agent Message Flow

### Agent Execution Flow

```
User → App → App-Bridge → Relay → Daemon → Agent Manager → Agent Provider
                                                          │
                                                          ▼
User ← App ← App-Bridge ← Relay ← Daemon ← Agent Manager ← Agent
```

### State Change Notification

```
Agent → Agent Manager → Daemon → Relay → App-Bridge → App → UI Update
```

### Agent Stall Detection Flow (StallMonitor)

```
Agent Provider ──SSE events──► AgentManager.handleStreamEvent()
                                      │
                                      ▼
                           StallMonitor.RecordEvent()
                                      │
                     ┌─────────────────┴─────────────────┐
                     │ Scan every 30s                    │
                     ▼                                    ▼
          ┌─────────────────────┐            ┌─────────────────────┐
          │  Inactivity Check   │            │  Repetition Check   │
          │  > 2 min no events  │            │  ≥ 6 identical / 10 │
          └──────────┬──────────┘            └──────────┬──────────┘
                     │                                  │
                     └────────────────┬─────────────────┘
                                      ▼
                           StallMonitor.interruptFn()
                                      │
                                      ▼
                           AgentManager.CancelAgentRun()
                                      │
                                      ▼
                           session.Interrupt()
                                      │
                                      ▼
                           emit turn_failed / turn_canceled
                                      │
                                      ▼
                            StallMonitor.UnregisterAgent()
```

**Grace Period Tightening:**

```
Session.expireGrace()
  │
  ▼
hasRunningAgentsWithProgress()?  ← Checks both LifecycleRunning and events within last 2 min
  │
  ├─ YES → Extend grace
  │
  └─ NO  → End grace, execute fullCleanup()
```

## Schedule Assistant Flow

Natural-language schedule parse uses one correlated RPC pair (`schedule/assist`) over the standard pipeline; the daemon then calls the host's configured LLM endpoint. The LLM only proposes — mutation happens on user confirm via the existing schedule RPCs.

### Parse (schedule/assist)

```
App (ScheduleAssistantPanel)
  │
  ▼
useScheduleAssist (stores thread in schedule-assistant-store, keyed by serverId)
  │
  ▼  WebSocket (schedule/assist, 120s timeout)
App-Bridge scheduleAssist() → Relay → Daemon
  │
  ▼
handleScheduleAssist → Assistant (per-session, lazy via sync.Once)
  │
  ├─ guards (message ≤2000 chars, timezone, transcript ≤10)
  ├─ rate limit (10/min) + single-flight per connection
  ├─ resolve default provider/model from config.llmProviders
  ├─ build prompt (system contract + agents/schedules context block)
  │
  ▼  HTTPS chat completion (OpenAI-compatible, non-streaming)
Configured LLM endpoint (Settings → General → LLM Providers)
  │
  ▼
extract + validate (schema + semantic; one retry on failure)
  │
  ▼  WebSocket (schedule/assist/response)
Return kind=proposal | clarify | answer | error (+ llmProvider/model echo)
```

### Confirm (existing RPCs — unchanged)

```
ProposalCard [Confirm]
  │
  ▼  op → schedule/create | update | pause | resume | delete
  │    (cron cadence converted local→UTC via cronToUTC;
  │     update merges proposal over schedule/inspect)
Daemon schedule.Store ─ Executor ─ daemonRunner ─▶ Target Agent
  (fire-time execution unchanged: agent → running agent;
   new-agent/provider → ephemeral agent via AgentManager)
```

See [Schedule Assistant](schedule-assistant.md) for the full architecture.

## Tmux RPC Message Flow

Tmux operations follow the standard Client → App-Bridge → Relay → Daemon pipeline using correlated request/response messages.

### Agent Discovery

```
App (TmuxDashboardScreen)
  │
  ▼
useAggregatedTmuxAgents (useQueries per host)
  │
  ├──► host A client.terminal.tmuxListAgents()
  ├──► host B client.terminal.tmuxListAgents()
  └──► host C client.terminal.tmuxListAgents()
           │
           ▼  WebSocket (tmux/list_agents)
      Relay → Daemon
           │
           ▼
      scanTmuxAgents() → tmux list-panes -a -F "..."
           │
           ▼
      parseTmuxPaneLines() → 3-layer detection
           │
           ▼  WebSocket (tmux/list_agents/response)
      Return []TmuxAgentInfo
```

### Pane Content Capture

```
App (TmuxPaneScreen)
  │
  ▼
useTmuxCapturePane(serverId, paneId, enabled, cols?)
  │
  ▼  WebSocket (tmux/capture_pane)
Relay → Daemon
  │
  ▼
captureTmuxPane(paneID, startLine, cols) → tmux capture-pane -t {paneId} -p -e -J -S {startLine}
  │
  ▼  WebSocket (tmux/capture_pane/response)
Return content string (with ANSI codes)
```

### Keystroke Injection

```
App (TmuxPaneScreen or TmuxPaneXtermScreen)
  │
  ▼
useTmuxPaneInput → tmux/list_agents on the target host
  │
  ▼  Check session name, pane ID and pane PID
tmuxSendKeys(paneId, keys, sendEnter)
  │
  ▼  WebSocket (tmux/send_keys)
Relay → Daemon
  │
  ▼
sendKeysToTmuxPane(paneID, keys, sendEnter) → tmux send-keys -t {paneId} {keys} [Enter]
  │
  ▼  WebSocket (tmux/send_keys/response)
Receipt → delivered or failed
Missing receipt after dispatch → inspect pane before any manual resend
```

### Status Line Query

```
App (TmuxDashboardScreen)
  │
  ▼
useTmuxStatusLines(agents)
  │
  ▼  WebSocket (tmux/status_line)
Relay → Daemon
  │
  ▼
tmux show-options -gv + display-message -p (status-left / status-right) + list-windows
  │
  ▼  WebSocket (tmux/status_line/response)
Return parsed status line segments with ANSI codes
```

See [Tmux Pane Content Loading](tmux-pane-content-loading.md) for the complete tmux subsystem documentation.

## Push Notification Flow

```
Native client → register_push_token(token, showPreview) → host token store
Agent attention → daemon presence policy
  ├─ Visible, recently active client focused on the agent → suppress alert
  ├─ Other recently active visible client → in-app alert on the most recent one
  └─ Otherwise → per-token body and channel → Expo → APNs or FCM → device
Notification tap → resolve host, agent and optional permission request → open UI
```

An approval requires an explicit response. The client waits for a matching host resolution and queries pending requests after a missing acknowledgement. See [push delivery and approval recovery](push-notifications.md).

## File Operation Flow

### File Browsing

```
App → App-Bridge → Relay → Daemon → File System → Response
```

### File Editing

```
App → App-Bridge → Relay → Daemon → Editor → File System → Response
```

## Terminal Session Flow

```
App → App-Bridge → Relay → Daemon → Terminal Manager → Shell → Output
```

## Heartbeat Mechanism

### Control Connection Heartbeat

```
Daemon          Relay
  │              │
  │── ping ────►│
  │              │
  │◄── pong ────│
  │              │
  │  (every 10s) │
```

### Data Connection Heartbeat

The daemon's `Session.pingLoop` (`daemon/internal/server/session.go`) sends WebSocket-level ping frames to the client every **5s** (`pingInterval`); a missing pong within the timeout expires the read deadline and triggers the disconnect/grace path. An application-level `ping` message handler also exists for on-demand latency probes (used by `agent-rpc.ts` `ping()`).

```
Daemon          Relay          Client
  │              │              │
  │── WS ping ──►│── forward ──►│
  │              │              │
  │◄── WS pong ──│◄── forward ──│
  │              │              │
  │  (every 5s)  │              │
```

## Error Handling Flow

### Connection Disconnection

```
1. Detect disconnection (timeout or network error)
2. Mark session status as disconnected
3. Attempt automatic reconnection (exponential backoff)
4. Notify user (if reconnection fails)
```

### Message Loss

```
1. Relay buffers messages (default 200)
2. Client reconnects and restores session
3. Replay buffered messages
```
