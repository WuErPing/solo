import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect } from "./fixtures";

type TermWindow = Window & { __soloTerminal?: import("@xterm/xterm").Terminal };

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
    await page.goto("/tmux-dashboard");
    const card = page.getByTestId("tmux-pane-card").filter({ hasText: id });
    const open = card.getByTestId("open-tmux-pane");
    await expect(open).toBeVisible({ timeout: 20_000 });
    const waitForText = (text: string) => page.waitForFunction(marker => {
      const buffer = (window as TermWindow).__soloTerminal?.buffer.active;
      if (!buffer) return false;
      let visible = "";
      for (let i = buffer.baseY; i < buffer.length; i++) {
        visible += buffer.getLine(i)?.translateToString(true) ?? "";
      }
      if (visible.includes(marker)) return true;
      return false;
    }, text, { timeout: 15_000 });
    const start = performance.now();
    await open.click();
    await waitForText("READY");
    const openMs = Math.round(performance.now() - start);
    await page.getByRole("button", { name: "Type directly in terminal" }).click();
    await expect(page.getByTestId("tmux-xterm-surface").locator("textarea")).toBeFocused();
    const bytesBefore = received;
    const echo: number[] = [];
    for (const key of "abcdefghij") {
      const t0 = performance.now();
      await page.keyboard.type(key);
      await waitForText("echo-" + key);
      echo.push(Math.round(performance.now() - t0));
    }
    const echoBytes = received - bytesBefore;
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
    await page.goto("about:blank");
    // Wait for the last 12s watcher lease to expire before sampling CPU time.
    await new Promise(resolve => setTimeout(resolve, 13_000));
    const cpu = cpuSeconds(pid);
    const idle = performance.now();
    await new Promise(resolve => setTimeout(resolve, 4000));
    const idleCpuPct = Math.round((cpuSeconds(pid) - cpu) * 1e5 / (performance.now() - idle) * 10) / 10;
    console.log("solo-perf", JSON.stringify({ openMs, echoMedianMs: echo[4], echoMaxMs: echo[9], echoBytes, scroll, idleCpuPct }));
  } finally {
    try { tmux("kill-session", "-t", id); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
