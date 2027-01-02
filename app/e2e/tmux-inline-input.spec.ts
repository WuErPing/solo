import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, expect } from "./fixtures";
import { openTmuxPaneXterm } from "./helpers/tmux-pane";

test("edit at the prompt, switch to direct keys and keep a pasted draft local", async ({ page }) => {
  test.setTimeout(90_000);
  const dir = await mkdtemp(path.join(tmpdir(), "solo-input-"));
  const session = "solo-inline-" + Date.now() + "-" + process.pid;
  const file = path.join(dir, "received");
  const program = path.join(dir, "qodercli");
  await writeFile(file, "");
  await writeFile(program, `#!/usr/bin/env node
const fs = require("node:fs");
process.stdin.setRawMode(true);
process.stdout.write("Ready\\r\\n> ");
process.stdin.on("data", (data) => fs.appendFileSync(process.argv[2], data));
`, { mode: 0o755 });
  const tm = (...args: string[]) => execFileSync("tmux", args, { timeout: 5000 });
  try {
    tm("new-session", "-d", "-s", session, "-x", "64", "-y", "18", process.execPath, program, file);
    tm("select-pane", "-T", "qodercli", "-t", session);
    await page.setViewportSize({ width: 390, height: 780 });
    await openTmuxPaneXterm(page, session);
    const surface = page.getByTestId("tmux-xterm-surface");
    const editor = page.getByTestId("tmux-xterm-input");
    await expect(page.getByRole("button", { name: "Compose" })).toBeVisible();
    await expect(editor).toHaveCount(0);
    await page.getByTestId("tmux-console-keys").click();
    await expect(page.getByTestId("tmux-xterm-key-Up")).toBeInViewport();
    await expect(page.getByTestId("tmux-xterm-key-C-c")).toBeInViewport();
    await page.getByTestId("tmux-console-tools").click();
    await expect(page.getByTestId("tmux-xterm-key-Up")).toHaveCount(0);
    await page.getByRole("button", { name: "Read & copy" }).click();
    await expect(page.getByTestId("tmux-key-Enter")).toHaveCount(0);
    await page.getByTestId("tmux-reader-select").click();
    await expect(page.getByText("Long press text to copy")).toBeVisible();
    await page.getByTestId("tmux-reader-return").click();
    // A cached frame is visible while the host revalidates the pane on return.
    await expect(page.getByRole("button", { name: "Compose" })).toBeEnabled();
    await expect(surface.locator(".xterm-screen")).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("");
    await surface.click({ position: { x: 60, y: 25 } });
    await expect(editor).toBeFocused();
    await editor.fill("保留中文草稿");
    for (const mode of ["fit", "original", "wrap"]) {
      const choice = page.getByTestId("tmux-width-" + mode);
      await choice.click();
      await expect(choice).toHaveAttribute("aria-selected", "true");
      await expect(editor).toHaveValue("保留中文草稿");
      await expect(editor).toBeFocused();
    }
    expect(await readFile(file, "utf8")).toBe("");
    await page.setViewportSize({ width: 390, height: 490 });
    await expect(editor).toBeInViewport();
    await expect(editor).toHaveValue("保留中文草稿");
    const editorBox = await editor.boundingBox();
    const surfaceBox = await surface.boundingBox();
    expect(editorBox!.y).toBeLessThan(surfaceBox!.y + 85);
    await page.getByRole("button", { name: "Send command" }).click();
    await expect.poll(() => readFile(file, "utf8")).toBe("保留中文草稿\r");
    await expect(editor).toHaveValue("");
    await page.getByRole("button", { name: "Type directly in terminal" }).click();
    const raw = surface.locator("textarea");
    await expect(raw).toBeFocused();
    await page.getByTestId("tmux-width-original").click();
    await expect(raw).toBeFocused();
    await page.keyboard.type("hello");
    await expect.poll(() => readFile(file, "utf8")).toBe("保留中文草稿\rhello");
    await raw.evaluate((node) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "one\ntwo");
      node.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect(editor).toHaveValue("one\ntwo");
    expect(await readFile(file, "utf8")).toBe("保留中文草稿\rhello");
    await page.getByRole("button", { name: "Hide keyboard" }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole("button", { name: "Compose" }).click();
    await expect(editor).toHaveValue("one\ntwo");
  } finally {
    try { tm("kill-session", "-t", "=" + session); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test("preview shows the recipient and one tap submits a bracketed prompt with one Enter", async ({ page }) => {
  const dir = await mkdtemp(path.join(tmpdir(), "solo-preview-"));
  const session = "solo-preview-" + Date.now() + "-" + process.pid;
  const file = path.join(dir, "input");
  const program = path.join(dir, "codex");
  await writeFile(file, "");
  await writeFile(program, `
process.stdin.setRawMode(true);
process.stdout.write("\\x1b[?2004hPreview fixture ready");
process.stdin.on("data", data => require("node:fs").appendFileSync(process.argv[2], data));
`);
  const tm = (...args: string[]) => execFileSync("tmux", args, { timeout: 5000, encoding: "utf8" });
  try {
    tm("new-session", "-d", "-s", session, "-x", "60", "-y", "15", process.execPath, program, file);
    const pane = tm("display-message", "-p", "-t", session, "#{pane_id}").trim();
    await page.setViewportSize({ width: 360, height: 720 });
    await openTmuxPaneXterm(page, session);
    await page.getByRole("button", { name: "Compose" }).click();
    await page.getByTestId("tmux-xterm-input").fill("continue");
    await page.getByRole("button", { name: "AI terminal assistant" }).click();
    const panel = page.getByTestId("tmux-ai-panel");
    await expect(panel.getByText("1. Send a message to Codex (current session)")).toBeVisible();
    await expect(panel.getByText("continue", { exact: true })).toBeVisible();
    await expect(panel).not.toContainText(pane);
    await panel.getByRole("button", { name: "Show details" }).click();
    await expect(panel).toContainText("Pane " + pane);
    await panel.getByRole("button", { name: "Hide details" }).click();
    await expect(panel).not.toContainText(pane);
    await panel.getByRole("button", { name: "Cancel" }).click();
    await expect(panel.getByText(/Automation stopped/)).toBeVisible();
    expect(await readFile(file, "utf8")).toBe("");
    await page.getByRole("button", { name: "AI terminal assistant" }).click();
    await panel.getByRole("button", { name: "Send & Enter" }).click();
    await expect.poll(() => readFile(file, "utf8")).toBe("\x1b[200~continue\x1b[201~\r");
    await expect(panel).toHaveCount(0);
    expect(await readFile(file, "utf8")).toBe("\x1b[200~continue\x1b[201~\r");
  } finally {
    try { tm("kill-session", "-t", "=" + session); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test("a shell defaults to Terminal and runs an explicit AI action only after submission", async ({ page }) => {
  const session = "solo-shell-" + Date.now() + "-" + process.pid;
  const tm = (...args: string[]) => execFileSync("tmux", args, { timeout: 5000, encoding: "utf8" });
  try {
    tm("new-session", "-d", "-s", session, "-x", "60", "-y", "15", "/bin/bash", "--noprofile", "--norc");
    await page.setViewportSize({ width: 360, height: 720 });
    await page.goto("/tmux-dashboard");
    await page.getByTestId("tmux-tab-other-panes").click();
    await page.getByTestId("tmux-pane-card").filter({ hasText: session }).getByTestId("open-tmux-pane").click();
    const surface = page.getByTestId("tmux-xterm-surface");
    await surface.click({ position: { x: 50, y: 75 } });
    await expect(surface.locator("textarea")).toBeFocused();
    await expect(page.getByTestId("tmux-xterm-input")).toHaveCount(0);
    await page.getByRole("button", { name: "AI terminal assistant" }).click();
    const editor = page.getByTestId("tmux-xterm-input");
    await expect(page.getByRole("button", { name: "Choose analysis model" })).toBeVisible();
    await editor.fill("Explain what happened here");
    await page.getByRole("button", { name: "Run with AI" }).click();
    await expect(page.getByText(/Choose model/)).toBeVisible();
    await expect(page.getByText(/No models available/)).toBeVisible();
    await page.getByRole("button", { name: "Configure providers" }).click();
    await expect(page.getByText("LLM Providers", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByText(/Choose model/)).toBeVisible();
    await page.getByTestId("tmux-ai-panel").getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Compose" }).click();
    await expect(editor).toHaveValue("Explain what happened here");
    expect(tm("capture-pane", "-p", "-t", session)).not.toContain("Explain what happened here");
    await editor.fill("查看当前目录");
    const capture = () => tm("capture-pane", "-p", "-t", session);
    expect(capture()).not.toContain("查看当前目录");
    await page.getByRole("button", { name: "AI terminal assistant" }).click();
    await expect(page.getByText(/Command completed · exit 0/)).toBeVisible();
    expect(capture()).toMatch(/SOLO_[a-f0-9]{32}:0/);
    expect(capture()).not.toContain("查看当前目录");
    await expect(editor).toHaveCount(0);
  } finally {
    tm("kill-session", "-t", "=" + session);
  }
});

test("rechecks a changed pane, preserves a draft and never replays input", async ({ page }) => {
  const session = "solo-recheck-" + Date.now() + "-" + process.pid;
  const tm = (...args: string[]) => execFileSync("tmux", args, { timeout: 5000 });
  tm("new-session", "-d", "-s", session, "sleep", "120");
  try {
    let phase = "live";
    let writes = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.routeWebSocket(new RegExp(":" + process.env.E2E_DAEMON_PORT + "\\b"), ws => {
      const server = ws.connectToServer();
      ws.onMessage(async raw => {
        const req = typeof raw === "string" && raw.startsWith("{") ? JSON.parse(raw).message : null;
        if (req?.type === "tmux/send_input" || req?.type === "tmux/send_keys") writes++;
        if (req?.type === "tmux/capture_pane" && req.sessionName === session) {
          if (phase === "interrupt" || phase === "reject") {
            if (phase === "interrupt") phase = "checking";
            ws.send(JSON.stringify({ type: "session", message: {
              type: "tmux/capture_pane/response",
              payload: { requestId: req.requestId, content: "", error: "Pane changed" },
            } }));
            return;
          }
          if (phase === "checking") await gate;
        }
        server.send(raw);
      });
    });
    await page.setViewportSize({ width: 360, height: 740 });
    await openTmuxPaneXterm(page, session);
    const keys = page.getByTestId("tmux-console-keys");
    const compose = page.getByRole("button", { name: "Compose" });
    const editor = page.getByTestId("tmux-xterm-input");
    const send = page.getByRole("button", { name: "Send command" });
    await expect(keys).toBeEnabled();
    phase = "interrupt";
    await expect(page.getByText("Reconnecting…")).toBeVisible();
    await expect(keys).toBeDisabled();
    await compose.click();
    await editor.fill("unsent during reconnect");
    await expect(send).toBeDisabled();
    phase = "live";
    release();
    await expect(send).toBeEnabled();
    await expect(editor).toHaveValue("unsent during reconnect");
    phase = "reject";
    const offline = page.getByTestId("tmux-recovery-draft");
    await expect(offline).toHaveValue("unsent during reconnect");
    await offline.fill("edited offline");
    phase = "live";
    await page.getByRole("button", { name: "Reconnect", exact: true }).click();
    await expect(keys).toBeEnabled();
    await compose.click();
    await expect(editor).toHaveValue("edited offline");
    await expect(send).toBeEnabled();
    expect(writes).toBe(0);
  } finally {
    tm("kill-session", "-t", session);
  }
});
