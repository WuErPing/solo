import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect } from "./fixtures";
import { openTmuxPaneXterm } from "./helpers/tmux-pane";

type TermWindow = Window & {
  __soloTerminal?: import("@xterm/xterm").Terminal;
  __soloGridStats: { writes: number; coalesced: number; misses: number; lastCommit: number };
  __soloStart?: number;
  __soloHome?: number;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round((sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2);
}

function cpuSeconds(pid: string) {
  const value = execFileSync("ps", ["-p", pid, "-o", "time="], { encoding: "utf8" });
  return value.trim().split(":").reduce((n, v) => n * 60 + Number(v), 0);
}

test("measures pane open, echo, scrolling and idle daemon CPU", async ({ page }) => {
  test.skip(process.env.SOLO_TMUX_PERF !== "1" || !process.env.TMUX_TMPDIR, "Run make perf-check");
  test.setTimeout(120_000);
  const dir = await mkdtemp(path.join(tmpdir(), "solo-metrics-"));
  const program = path.join(dir, "qodercli");
  const id = "perf-" + process.pid;
  const tmux = (...args: string[]) => execFileSync("tmux", args, { timeout: 5000 });
  const pid = process.env.E2E_DAEMON_PID!;
  let received = 0;
  page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
    received += Buffer.byteLength(payload);
  }));
  try {
    await writeFile(program, [
      "process.stdin.setRawMode(true);",
      "for (let i=0; i<600; i++) process.stdout.write(i + ' ' + 'a'.repeat(70) + '\\r\\n');",
      "process.stdout.write('READY');",
      "process.stdin.on('data', b => process.stdout.write('echo-' + b));",
    ].join("\n"));
    tmux("-f", "/dev/null", "new-session", "-d", "-s", id, "-x", "100", "-y", "32", process.execPath, program);
    tmux("select-pane", "-T", "qodercli", "-t", id);
    await page.setViewportSize({ width: 390, height: 780 });
    await page.addInitScript(() => {
      const testWindow = window as TermWindow;
      testWindow.__soloGridStats = { writes: 0, coalesced: 0, misses: 0, lastCommit: 0 };
      const start = () => { testWindow.__soloStart = performance.now(); };
      window.addEventListener("click", start, true);
      window.addEventListener("keydown", start, true);
      if (location.pathname !== "/") return;
      const ready = () => {
        const settings = document.querySelector('[data-testid="home-settings"]');
        if (settings?.getBoundingClientRect().width) testWindow.__soloHome = performance.now();
        else requestAnimationFrame(ready);
      };
      requestAnimationFrame(ready);
    });
    await page.goto("/");
    await expect(page.getByTestId("home-settings")).toBeVisible({ timeout: 20_000 });
    const homeMs = Math.round(await (await page.waitForFunction(() => (window as TermWindow).__soloHome ?? 0)).jsonValue());
    const bundleMs = await page.evaluate(() => Math.round(Math.max(0, ...performance.getEntriesByType("resource")
      .filter(r => r.name.includes(".bundle")).map(r => r.duration))));
    await page.goto("/");
    const reloadHomeMs = Math.round(await (await page.waitForFunction(() => (window as TermWindow).__soloHome ?? 0)).jsonValue());
    await page.goto("/tmux-dashboard");
    const card = page.getByTestId("tmux-pane-card").filter({ hasText: id });
    const open = card.getByTestId("open-tmux-pane");
    await expect(open).toBeVisible({ timeout: 20_000 });
    const waitForText = (text: string) => page.waitForFunction(marker => {
      const buffer = (window as TermWindow).__soloTerminal?.buffer.active;
      if (!buffer) return 0;
      let visible = "";
      for (let i = buffer.baseY; i < buffer.length; i++) {
        visible += buffer.getLine(i)?.translateToString(true) ?? "";
      }
      const w = window as TermWindow;
      if (visible.includes(marker) && w.__soloStart !== undefined && w.__soloGridStats.lastCommit >= w.__soloStart) {
        return w.__soloGridStats.lastCommit - w.__soloStart;
      }
      return 0;
    }, text, { polling: 5, timeout: 15_000 });
    const start = performance.now();
    await open.click();
    const clickToCommitMs = Math.round(await (await waitForText("READY")).jsonValue());
    const openMs = Math.round(performance.now() - start);
    await page.getByRole("button", { name: "Type directly in terminal" }).click();
    await expect(page.getByTestId("tmux-xterm-surface").locator("textarea")).toBeFocused();
    const bytesBefore = received;
    const echo: number[] = [];
    const commits: number[] = [];
    for (const key of "abcdefghij") {
      const t0 = performance.now();
      await page.keyboard.type(key);
      commits.push(await (await waitForText("echo-" + key)).jsonValue());
      echo.push(Math.round(performance.now() - t0));
    }
    const echoBytes = received - bytesBefore;
    const grid = await page.evaluate(() => (window as TermWindow).__soloGridStats);
    expect(grid.writes).toBeGreaterThanOrEqual(10);
    expect(grid.misses).toBe(0);
    const keyToCommitMs = median(commits);
    echo.sort((a, b) => a - b);
    const scroll = await page.evaluate(async () => {
      const term = (window as TermWindow).__soloTerminal!;
      const spans: number[] = [];
      const start = term.buffer.active.viewportY;
      let last = await new Promise<number>(requestAnimationFrame);
      for (let i = 0; i < 60; i++) {
        term.scrollLines(-1);
        const now = await new Promise<number>(requestAnimationFrame);
        spans.push(now - last);
        last = now;
      }
      spans.sort((a, b) => a - b);
      return { lines: start - term.buffer.active.viewportY, p95Ms: Math.round(spans[56]), over32Ms: spans.filter(n => n > 32).length };
    });
    expect(scroll.lines).toBeGreaterThan(0);
    const edge = await page.evaluate(() => {
      const term = (window as TermWindow).__soloTerminal!;
      const buf = term.buffer.active;
      const before = { base: buf.baseY, first: buf.getLine(0)?.translateToString(true) };
      term.scrollToTop();
      return before;
    });
    await page.waitForFunction(before => {
      const buf = (window as TermWindow).__soloTerminal!.buffer.active;
      return buf.baseY > before.base && buf.viewportY > 0 &&
        buf.getLine(buf.viewportY)?.translateToString(true) === before.first;
    }, edge, { timeout: 8000 });
    await page.getByRole("button", { name: "Jump to latest output" }).click();
    await page.waitForFunction(base => {
      const buf = (window as TermWindow).__soloTerminal!.buffer.active;
      return buf.baseY <= base && buf.viewportY === buf.baseY;
    }, edge.base, { timeout: 8000 });
    await page.goto("about:blank");
    // Wait for the last 12s watcher lease to expire before sampling CPU time.
    await new Promise(resolve => setTimeout(resolve, 13_000));
    const cpu = cpuSeconds(pid);
    const idle = performance.now();
    await new Promise(resolve => setTimeout(resolve, 4000));
    const idleCpuPct = Math.round((cpuSeconds(pid) - cpu) * 1e5 / (performance.now() - idle) * 10) / 10;
    const report = { homeMs, bundleMs, reloadHomeMs, openMs, clickToCommitMs, echoMedianMs: median(echo), keyToCommitMs,
      echoMaxMs: echo[9], echoBytes, scroll, idleCpuPct, writes: grid.writes, misses: grid.misses, coalesced: grid.coalesced };
    console.log("solo-perf", JSON.stringify(report));
    if (process.env.SOLO_PERF_STRICT === "1") {
      expect.soft(homeMs).toBeLessThan(1500);
      expect.soft(clickToCommitMs).toBeLessThan(100);
      expect.soft(keyToCommitMs).toBeLessThan(25);
    }
  } finally {
    try { tmux("kill-session", "-t", id); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test("keeps input and the final row during delayed captures and burst notifications", async ({ page }) => {
  test.skip(process.env.SOLO_TMUX_PERF !== "1" || !process.env.TMUX_TMPDIR, "Run make perf-check");
  const dir = await mkdtemp(path.join(tmpdir(), "solo-delay-"));
  const program = path.join(dir, "qodercli");
  const session = "delay-" + process.pid;
  const tmux = (...args: string[]) => execFileSync("tmux", args, { timeout: 5000 });
  await writeFile(program, [
    "process.stdin.setRawMode(true);",
    "process.stdout.write('READY>');",
    "process.stdin.on('data', b => process.stdout.write(b));",
  ].join("\n"));
  tmux("-f", "/dev/null", "new-session", "-d", "-s", session, "-x", "80", "-y", "24", process.execPath, program);
  try {
    tmux("select-pane", "-T", "qodercli", "-t", session);
    let captures = 0, inFlight = 0, peak = 0;
    let armed = false;
    await page.routeWebSocket(new RegExp(":" + process.env.E2E_DAEMON_PORT + "\\b"), ws => {
      const server = ws.connectToServer();
      ws.onMessage(data => {
        if (armed && typeof data === "string" && data.includes("tmux/capture_pane")) {
          const request = JSON.parse(data).message;
          if (request?.type === "tmux/capture_pane") {
            peak = Math.max(peak, ++inFlight);
            if (++captures === 1) {
              for (let i = 0; i < 25; i++) ws.send(JSON.stringify({
                type: "session", message: { type: "tmux/pane_changed", payload: { paneIds: [request.paneId] } },
              }));
            }
          }
        }
        server.send(data);
      });
      server.onMessage(async data => {
        if (armed && inFlight > 0 && typeof data === "string" && data.includes("tmux/capture_pane/response")) {
          await new Promise(resolve => setTimeout(resolve, 180));
          inFlight--;
        }
        ws.send(data);
      });
    });
    await openTmuxPaneXterm(page, session);
    await page.getByRole("button", { name: "Type directly in terminal" }).click();
    await expect(page.getByTestId("tmux-xterm-surface").locator("textarea")).toBeFocused();
    armed = true;
    await page.keyboard.type("slow-link");
    await page.waitForFunction(() => {
      const buf = (window as TermWindow).__soloTerminal?.buffer.active;
      return buf?.getLine(buf.baseY + buf.cursorY)?.translateToString(true).includes("READY>slow-link");
    });
    expect(peak).toBe(1);
    expect(captures).toBeLessThanOrEqual(5);
    console.log("solo-delay", JSON.stringify({ captures, peak, delayMs: 180, notifications: 25 }));
    await page.goto("about:blank");
  } finally {
    try { tmux("kill-session", "-t", session); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
