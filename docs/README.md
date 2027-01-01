# Solo — Documentation Index

> **Purpose**: Persistent context base for Solo development, CI/CD, and architecture decisions.
> **Organizing principle**: PADD (Product & Architecture Driven Development) — all context as code, co-located with the repo.
> **Last updated**: 2026-12-31

---

## Guides for AI agents

- [Use Solo](agents/usage.md) to pair a host, run an agent, check delivery or schedule a task.
- [Technical reference](agents/technical-reference.md) covers the stack, source directories, build commands and verification.

## Directory Structure

```
docs/
├── README.md                              ← You are here (master index / SSOT entry point)
├── agents/
│   ├── usage.md                           # Operating Solo on behalf of a user
│   └── technical-reference.md             # Stack, implementation, build and verification
├── configuration.md                       # ~/.solo/ config files reference
├── examples/                              ← Config file examples
│   └── config.json.example
│
├── product/                               ← ── Product-side facts ──
│   ├── roadmap-2026.md                    # North-star roadmap (vision, pillars, KPIs)
│   ├── iterations-0.21-0.23.md            # Home, task review and Usage acceptance checks
│   ├── features.md                        # Full feature tree + UI component catalogue
│   ├── agent-send-presets-design.md       # Agent send button presets design
│   ├── prd/                               # Per-feature PRD / specs
│   │   ├── loop-schedule-spec.md          # Loop-as-Schedule unification spec
│   │   ├── product-layer-evolution.md     # Multica-inspired product layer evolution PRD
│   │   ├── product-task-unification.md    # Product + Task unification PRD (6 → 2 concepts)
│   │   └── provider-hub-design.md         # Provider Hub / CC-Switch migration design
│   └── assets/roadmap-2026/               # Roadmap diagrams
│
├── architecture/                          ← ── Architecture-side facts ──
│   ├── README.md                          # Multi-view overview & diagrams
│   ├── components.md                      # Component contracts (App·Bridge·Daemon·Relay·CLI·Protocol)
│   ├── data-flow.md                       # Network topology, WS message flow, E2EE, session lifecycle
│   ├── deployment.md                      # How to deploy (commands, configs, troubleshooting)
│   ├── push-notifications.md              # Expo delivery, Android channels and approval recovery
│   ├── schedule-assistant.md              # Chat-based NL schedule assistant
│   ├── session-memory-persistence.md      # Turn recording & memory layer
│   ├── agent-stall-detection.md           # Stuck-loop detection & grace fix
│   ├── timeline-design.md                 # Head/Tail buffers, Seq Gate, deduplication
│   ├── tmux-pane-content-loading.md       # Tmux agent detection, capture, push refresh, diffing
│   ├── daemon-supervision.md              # solo-supervisor watchdog, exit-code contract, version switching
│   └── *.svg / *.png                      # Architecture diagrams
│
├── decisions/                             ← ── ADR (Architecture Decision Records) ──
│   ├── README.md                          # ADR index + conventions
│   ├── adr-template.md                    # Template (includes tech-debt repayment section)
│   ├── adr-001-*.md                       # Shared Agent Template for Loop & Schedule
│   ├── adr-002-*.md                       # Product + Task Unification
│   ├── adr-003-*.md                       # Supervisor exit-code restart contract
│   ├── adr-004-*.md                       # Daemon version switching (versions dir + pointer)
│   └── adr-005-*.md                       # Supervisor crash fallback to a working build
│
├── debt/                                  ← ── Tech Debt Registry (PADD §4) ──
│   ├── README.md                          # Registry rules + entry template
│   └── debt-001-memory-config-opt-out.md  # DEBT-001: Session-memory config opt-out (Resolved 2026-09-23)
│
├── infrastructure/                        ← ── Infra facts (PADD §5, independent layer) ──
│   ├── README.md                          # Layer overview
│   ├── topology.md                        # Physical deployment, servers, DNS, network path
│   └── capacity.md                        # QPS limits, connection limits, scaling ceiling
│
├── verification/                          ← ── Verification Strategy (PADD §6) ──
│   ├── README.md                          # Six-layer verification mapping for Solo
│   ├── test-strategy.md                   # TDD rules, pyramid, commands, coverage goals
│   └── reports/                           # Audit & coverage reports
│       ├── test-coverage.md
│       ├── web-android-2026-12-26.md      # Route review, reconnect and action safeguards
│       ├── web-android-2026-12-25.md      # Web regression and Android device verification
│       └── test-quality-audit-2026-07.md
│
├── process/                               ← ── Process facts (PADD §3-4) ──
│   └── review-checklist.md                # Dual-impact review (product + architecture)
│
├── design/                                ← Feature design proposals
│   ├── tmux-keybar-ui-redesign.md         # Three-layer keybar (Implemented 2026-07-28)
│   ├── multi-agent-collaboration.md       # Task Groups: L1/L2 multi-agent collab (Proposal)
│   └── web-qr-login.md                    # Web QR login via one-time relay pairing channel (Implemented 2026-10-12)
│
├── providers/                             ← AI provider integration research
│   ├── kimi-wire-vs-acp.md
│   └── kimi-cursor-integration.md
│
├── release/                               ← Release process (build + deploy)
│   ├── README.md                          # Pipeline overview & module index
│   ├── versioning.md                      # SemVer rules, CHANGELOG, tags
│   ├── relay.md / daemon.md / cli.md / mobile-app.md
│
└── analysis/                              ← Deep-dive analyses (staging area)
    ├── README.md                          # Sub-index + graduation rule
    └── *.md                               # Subsystem analyses, reviews
```

---

## 0 · Decisions

Architecture Decision Records capture significant design decisions, including context, alternatives, consequences, and any accepted tech debt.

| Document | Status | Summary |
|----------|--------|---------|
| [ADR-001: Shared Agent Template](decisions/adr-001-shared-agent-template-for-loop-and-schedule.md) | Accepted | Unify Loop and Schedule on `protocol.AgentSessionConfig` (`AgentTemplate`). |
| [ADR-002: Product + Task Unification](decisions/adr-002-product-task-unification.md) | Proposed | Radical simplification of the product domain model: 6 concepts → 2 (Product + Task). |
| [ADR-003: Supervisor Process with Exit-Code Restart Contract](decisions/adr-003-supervisor-exit-code-restart-contract.md) | Accepted | `solo-supervisor` respawns the daemon by exit code (42=restart, 0=shutdown); WS protocol is the only control channel. |
| [ADR-004: Daemon Version Switching via Versions Directory and Pointer File](decisions/adr-004-daemon-version-switching.md) | Accepted | `~/.solo/versions/` + `current` pointer; supervisor re-resolves the binary per spawn; switch = write pointer + exit 42. |
| [ADR-005: Supervisor Crash Fallback to a Working Daemon Build](decisions/adr-005-supervisor-crash-fallback.md) | Accepted | Crash breaker blacklists a failing build and rewrites `~/.solo/versions/current` to the last working version. |

Conventions & template: [`decisions/README.md`](decisions/README.md)

---

## 1 · Tech Debt Registry

All architectural compromises with repayment windows (PADD §4).

→ [`debt/README.md`](debt/README.md)

---

## 2 · Architecture

System design, component contracts, and runtime behaviour.

| Document | Type | Summary |
|----------|------|---------|
| [Architecture Overview](architecture/README.md) | Reference | Layer diagram, component table, quick links |
| [Components](architecture/components.md) | Reference | App · App-Bridge · Daemon · Relay · CLI · Protocol |
| [Data Flow](architecture/data-flow.md) | Reference | Network topology, WS flow, E2EE, Pairing Link, session lifecycle |
| [Timeline Design](architecture/timeline-design.md) | Design | Head/Tail buffers, Seq Gate, bootstrap, batching |
| [Session Memory Persistence](architecture/session-memory-persistence.md) | Design | TurnRecorder, `~/.solo/memory/` layout |
| [Agent message delivery](architecture/agent-message-delivery.md) | Reference | Receipts, queue recovery, cancellation and validation |
| [Agent Stall Detection](architecture/agent-stall-detection.md) | Design | Inactivity & repetition detection, grace-period |
| [Deployment](architecture/deployment.md) | Runbook | Systemd, Docker, Nginx, ports, troubleshooting |
| [Push Notifications](architecture/push-notifications.md) | Reference | Presence policy, preview privacy, Android channels and cross-device approvals |
| [Tmux Pane Content Loading](architecture/tmux-pane-content-loading.md) | Reference | Pane discovery, capture, refresh, draft recovery and delivery receipts |
| [Schedule Assistant](architecture/schedule-assistant.md) | Design | NL schedule parse, proposal-only safety, `schedule/assist` RPC |
| [Daemon Supervision](architecture/daemon-supervision.md) | Design | `solo-supervisor` process, exit-code contract, restart/shutdown flow, respawn policy |

**Key facts (always-on context)**:
- Daemon: `127.0.0.1:17612`; Relay: `127.0.0.1:8081` (behind Nginx :443)
- Production relay: `solo.up2ai.top:443` (never raw IP:8081)
- E2EE: X25519 + XSalsa20-Poly1305
- Pairing Link: `https://solo.up2ai.top/#offer={base64url(ConnectionOfferV2)}`

---

## 3 · Infrastructure

Physical environment facts — independent of product, shared across services.

| Document | Summary |
|----------|---------|
| [Topology](infrastructure/topology.md) | Server inventory, DNS, network path, security group constraints |
| [Capacity](infrastructure/capacity.md) | Connection limits, buffer sizes, scaling ceiling, known bottlenecks |

---

## 4 · Product

Roadmap, feature inventory, and per-feature PRD/specs.

| Document | Type | Summary |
|----------|------|---------|
| [2026 Roadmap](product/roadmap-2026.md) | Roadmap | v3.0 Task-delivery edition: Product/Task domain model, Delivery Loop, three pillars, quarterly plan, KPIs, risks |
| [App v0.21–v0.23](product/iterations-0.21-0.23.md) | Guide | Home, run review and provider scheduling with acceptance checks |
| [Agent Center](product/agent-center.md) | Guide | Cross-host discovery, session access, status signals and scheduling |
| [Ideas and Tasks](product/ideas.md) | Guide | Cross-host automation, execution windows, quotas, verification and recovery |
| [Features](product/features.md) | Reference | Web and Android workflows, Inbox, Markdown, automation and UI components |
| [Task scheduler](product/task-scheduler.md) | Guide | Host controls, budgets, automatic routing and workflows |
| [Task verification](product/task-verification.md) | Guide | Run-bound evidence, diagnostics and restart recovery |
| [Task storage](product/task-storage.md) | Guide | History retention, integrity checks, offline backup and recovery |
| [Standby hosts](product/standby.md) | Guide | Single-slot takeover and opt-in continuous hosting |
| [Loop Schedule Spec](product/prd/loop-schedule-spec.md) | PRD/Spec | Loop-as-Schedule unification: protocol, daemon, executors, migration |
| [Provider Hub Design](product/prd/provider-hub-design.md) | PRD/Design | Provider Hub, Local API Proxy, MCP/Skills/Prompts, config exporter |
| [Product Layer Evolution](product/prd/product-layer-evolution.md) | PRD | Absorb Multica abstractions: Skills, Profiles, unified Task, Board, Inbox, Triggers |
| [Product + Task Unification](product/prd/product-task-unification.md) | PRD | Radical simplification: 6 concepts → 2 (Product + Task), full data model, migration plan |
| [Agent Send Presets](product/agent-send-presets-design.md) | Design | Agent-specific tmux send button presets |

---

## 5 · Verification

Six-layer verification strategy and reports (PADD §6).

| Document | Summary |
|----------|---------|
| [Verification Strategy](verification/README.md) | Six-layer mapping to Solo tooling |
| [Tmux performance](verification/tmux-performance.md) | Isolated measurements for pane open, input echo, scroll frames, bandwidth and idle CPU |
| [Test Strategy](verification/test-strategy.md) | TDD rules, pyramid, commands, coverage goals |
| [Web and Android route review](verification/reports/web-android-2026-12-26.md) | 2026-12-26 findings and verification for all 33 routes |
| [Web and Android verification](verification/reports/web-android-2026-12-25.md) | 2026-12-25 regression coverage, APK digest, device results and outstanding checks |
| [Test Coverage Report](verification/reports/test-coverage.md) | Unified coverage: Go + App + E2E |
| [Test Quality Audit](verification/reports/test-quality-audit-2026-07.md) | Unit-test quality issues + fix tracking |

---

## 6 · Process

Governance artifacts for the PADD dual-driven workflow.

| Document | Summary |
|----------|---------|
| [Dual-Impact Review Checklist](process/review-checklist.md) | Product + architecture + debt + verification review gates |

---

## 7 · Design

Feature design proposals (pre-implementation or recently implemented).

| Document | Status | Summary |
|----------|--------|---------|
| [Tmux Keybar UI Redesign](design/tmux-keybar-ui-redesign.md) | Implemented (2026-07-28) | Three-layer keybar layout |
| [Multi-Agent Collaboration](design/multi-agent-collaboration.md) | Proposal | Task Groups: L1 parallel + L2 pipeline first, L3 converged, L4/A2A deferred |
| [Web QR Login](design/web-qr-login.md) | Implemented (2026-10-12) | One-time relay pairing channel; phone approves, sealed offer to browser; zero daemon/relay changes |

---

## 8 · Providers

AI provider integration research and implementation plans.

| Document | Summary |
|----------|---------|
| [Kimi Wire vs ACP](providers/kimi-wire-vs-acp.md) | Historical comparison for Kimi CLI v1 |
| [Kimi & Cursor-Agent Integration](providers/kimi-cursor-integration.md) | Wire chat and Kimi Code ACP schedules |

**Implemented**: Claude, Kimi (Wire and ACP), OpenCode (SSE), Pi, Codex.
**Dev-only**: Mock (`SOLO_ENABLE_MOCK_PROVIDER=1`). **Planned**: Cursor-Agent.

---

## 9 · Technical Analysis

Deep dives — a staging area. Conclusions graduate to `decisions/`, `architecture/`, or `verification/`.

→ [`analysis/README.md`](analysis/README.md) (full sub-index with status and chronology)

---

## 10 · Release

How to cut a release — build and deploy per module.

| Document | Summary |
|----------|---------|
| [Release Process](release/README.md) | Pipeline: version → CHANGELOG → tag → build → deploy → verify |
| [Versioning](release/versioning.md) | Per-module version locations, SemVer, tags |
| [Relay](release/relay.md) | Build + scp/restart, verify, rollback |
| [Daemon](release/daemon.md) | Build + user-systemd deploy |
| [CLI](release/cli.md) | Build + binary distribution |
| [Mobile App](release/mobile-app.md) | EAS builds, timestamped local Android APK, in-place install and device checks |

---

## 11 · Build & CI/CD Quick Reference

### Build targets

| Target | Command | Output |
|--------|---------|--------|
| Darwin binaries | `make darwin` | `output/darwin/{solo,solo-relay,solo-cli,solo-usage,solo-supervisor}` |
| Linux binaries | `make linux` | `output/linux/{solo,solo-relay,solo-cli,solo-supervisor}` |
| Restart daemon (supervised) | `make restart` | Builds, publishes `solo-$(VERSION)` into `~/.solo/versions/`, updates the `current` pointer, starts `solo-supervisor` |
| Dev (daemon + web) | `make dev` | daemon :17612 + Expo :19000 |
| Deploy relay | `make deploy-solo-relay` | scp + systemctl restart |

### CI pipeline

| Workflow | Job | Steps |
|----------|-----|-------|
| `ci.yml` | `go` (matrix) | `go mod verify` → build → test → coverage → golangci-lint v2 |
| `ci.yml` | `js` | npm ci → lint → typecheck → test → coverage |
| `ci.yml` | `arch-boundaries` | `scripts/check-arch-boundaries.sh` |
| `e2e-nightly.yml` | `e2e` | Playwright (44 specs), daily 02:00 UTC |
| `semantic-check.yml` | `adr-consistency` | Advisory LLM ADR check (never blocks) |

### Tech stack

| Layer | Stack |
|-------|-------|
| Backend | Go 1.26.12 · gorilla/websocket · creack/pty · slog |
| Frontend | Expo 58 · React Native 0.88 · React 19 · TypeScript |
| State | Zustand · @tanstack/react-query · React Context |
| Crypto | X25519 + XSalsa20-Poly1305 (E2EE) |
| Deploy | Systemd · Docker · Nginx + Let's Encrypt |
| CI | GitHub Actions · golangci-lint v2 · ESLint |

---

## 12 · How to Use These Docs

1. **Starting a feature** → read `architecture/` first, then check `product/prd/` for specs.
2. **Making a decision** → check `decisions/` for existing ADRs; use `adr-template.md` for new ones.
3. **Accepting a compromise** → create a `debt/` entry with repayment window (PADD rule).
4. **Reviewing a change** → use `process/review-checklist.md` (dual-impact: product + architecture).
5. **Understanding capacity** → `infrastructure/` for topology and scaling limits.
6. **Planning verification** → `verification/README.md` for the six-layer model.
7. **Adding a provider** → `providers/` for protocol decisions, then `architecture/components.md`.
8. **Debugging connectivity** → `architecture/data-flow.md` + `architecture/deployment.md`.
9. **Cutting a release** → `release/README.md` + `release/versioning.md`.
10. **Agent/context boot** → the `solo-dev-base` skill loads key facts from this index automatically.
