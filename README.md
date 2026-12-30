<h1 align="center">Solo</h1>

<p align="center">Run coding agents on your own computers. Follow their work from the web or an Android phone.</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a>&thinsp; ·&thinsp;
  <a href="CHANGELOG.md#0200---2026-12-30">What’s new in 0.20.0</a>&thinsp; ·&thinsp;
  <a href="docs/agents/usage.md">AI agent guide</a>&thinsp; ·&thinsp;
  <a href="docs/agents/technical-reference.md">Tech docs</a>
</p>

<p align="center">
  <a href="docs/product/assets/android-home.png"><img src="docs/product/assets/android-preview.svg" width="332" alt="Solo Home in a mobile browser with a recent workspace, Agent Center and two example hosts" /></a>
  <a href="docs/product/assets/android-usage.png"><img src="docs/product/assets/android-usage-preview.svg" width="332" alt="Example Kimi and Codex quotas in the mobile web app. The fill shows usage and the red marker shows how much of the quota period has elapsed." /></a>
</p>

## Start with one host

Install and sign in to **Claude Code, Codex, Kimi, OpenCode or Pi** on the computer that holds your project. Follow the [setup guide](docs/agents/usage.md#first-time-setup) to start Solo and connect a browser or phone. Open **Home → Projects** on the host card and choose a workspace.

## Secure pairing and messaging

**Scan only a trusted host’s QR code. Keep the code and pairing link private.** Your phone reads the host ID, public key and Relay address from the code. The private key stays on the host.

![Your phone encrypts requests. Relay forwards the ciphertext. The host verifies and decrypts each request, then encrypts the reply.](docs/product/assets/security-en.svg)

The host connects to Relay, so you don’t need to open a public port. Messages on this connection are [encrypted end to end](docs/architecture/data-flow.md#end-to-end-encryption-e2ee-flow) between your phone and the host service. Relay sees routing IDs and connection activity but cannot read your commands, code or replies.

## What you can do

- **Continue a session.** [Agent Center](docs/product/agent-center.md) lists managed sessions and local agent processes. Open a Solo chat or a verified tmux pane. Other running processes are view-only. From a terminal, run `solo-cli agent discover`.
- **Schedule work.** Save an [Idea](docs/product/ideas.md), run it once or schedule it. [Tasks](docs/product/task-scheduler.md) shows progress and verification results across hosts. You can close the app while the host works. After a service restart, Solo checks saved progress before resuming eligible runs.
- **Review the output.** Open HTML, Markdown or SVG in the workspace. Pan across wide reports, search the page or rotate just the reader. In an HTML preview, choose **… → Agent** to add a selection, screenshot or console errors to a draft. Review the draft before sending.

HTML previews keep the current page visible during a disconnect. Solo saves reading positions across launches and keeps recent page snapshots in memory. Compatible CSS changes appear in place. New hosts send file change notifications. On older hosts with preview support, Solo checks periodically.

**Before upgrading a host to 0.20.0**, [stop the service and back up your Solo directory](docs/product/task-storage.md#升级前准备). The first start migrates the task database. Older services cannot read the new state.
