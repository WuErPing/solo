/**
 * E2E test: Verify display modes on the tmux pane xterm screen.
 *
 * Exercises wrap, original and scaled modes on a wide tmux pane.
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, chmod, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, expect } from "./fixtures";
import { expectMountedAfterResume, openTmuxPaneXterm } from "./helpers/tmux-pane";

test.describe("tmux pane display modes", () => {
  test.describe.configure({ timeout: 90_000 });

  let fakeBinDir: string | null = null;
  let sessionName: string | null = null;

  test.beforeAll(async () => {
    fakeBinDir = await mkdtemp(path.join(tmpdir(), "solo-fake-wide-"));

    // Create a script that outputs wide content (200 columns) and stays alive.
    const fakeWide = path.join(fakeBinDir, "qodercli");
    await writeFile(
      fakeWide,
      `#!/usr/bin/env node
// Output a line that is 200 characters wide.
const line = "W".repeat(200);
process.stdout.write(line + "\\r\\n");
process.stdout.write("second line of wide content".padEnd(200, "X") + "\\r\\n");
for (let i = 0; i < 195; i++) {
  process.stdout.write(("row-" + String(i).padStart(3, "0") + " | ").padEnd(99, "A") + "\\r\\n");
}
setInterval(() => {}, 60_000);
`,
    );
    await chmod(fakeWide, 0o755);

    sessionName = `solo-wide-${Date.now()}-${process.pid}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH ?? ""}`,
      TMUX: undefined,
    };

    // Start a detached tmux session running our wide-content script.
    execFileSync("tmux", ["new-session", "-d", "-s", sessionName, "-x", "200", "-n", "main", process.execPath, fakeWide], {
      env,
      timeout: 10_000,
    });

    // Set the pane title so the daemon's agent detection finds it.
    execFileSync("tmux", ["select-pane", "-T", "qodercli", "-t", `${sessionName}:0.0`], {
      timeout: 5_000,
    });

    // Give tmux a moment to create the pane.
    await new Promise((resolve) => setTimeout(resolve, 500));
  });

  test.afterAll(async () => {
    if (sessionName) {
      try {
        execFileSync("tmux", ["kill-session", "-t", sessionName], { timeout: 5_000 });
      } catch {
        // Session may already be gone; ignore.
      }
    }
    if (fakeBinDir) {
      await rm(fakeBinDir, { recursive: true, force: true });
    }
  });

  test("wraps wide content at the 1:1 font size and keeps the remote pane intact", async ({ page }) => {
    test.setTimeout(60_000);

    await page.setViewportSize({ width: 360, height: 785 });
    await openTmuxPaneXterm(page, sessionName!);

    // Wait for the xterm surface to appear.
    const surface = page.getByTestId("tmux-xterm-surface");
    await expect(surface).toBeVisible({ timeout: 15_000 });

    const wrap = page.getByTestId("tmux-width-wrap");
    const fit = page.getByTestId("tmux-width-fit");
    const original = page.getByTestId("tmux-width-original");

    const measure = () => surface.evaluate((root) => {
      const term = (window as Window & { __soloTerminal?: import("@xterm/xterm").Terminal }).__soloTerminal;
      if (!term) return null;
      const buffer = term.buffer.active;
      const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "");
      const screen = root.querySelector(".xterm-screen") as HTMLElement;
      return { cols: term.cols, font: term.options.fontSize, text: lines.join("").slice(0, 400),
        lastRowVisible: screen.getBoundingClientRect().bottom <= root.firstElementChild!.getBoundingClientRect().bottom + 1,
        left: root.scrollLeft,
        scaled: screen.getBoundingClientRect().width < screen.offsetWidth - 1,
        pan: getComputedStyle(root).overflowX === "auto" && root.scrollWidth > root.clientWidth,
        fits: screen.getBoundingClientRect().width <= root.clientWidth + 1 };
    });
    const text = "W".repeat(200) + "second line of wide content".padEnd(200, "X");
    await expect(wrap).toHaveAttribute("aria-selected", "true");
    await expect.poll(measure).toMatchObject({ text, scaled: false, pan: false, fits: true });
    const initial = (await measure())!;
    expect(initial.cols).toBeLessThan(200);
    await page.setViewportSize({ width: 785, height: 360 });
    await expect.poll(async () => (await measure())?.cols).toBeGreaterThan(initial.cols);
    await expect.poll(measure).toMatchObject({ font: initial.font, text, scaled: false, fits: true });
    await page.setViewportSize({ width: 320, height: 680 });
    for (const option of [wrap, original, fit]) await expect(option).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await measure())?.cols).toBeLessThan(initial.cols);
    await page.setViewportSize({ width: 360, height: 785 });
    await expect.poll(measure).toEqual(initial);
    await original.click();
    await expect(original).toHaveAttribute("aria-selected", "true");
    await expect.poll(measure).toMatchObject({ font: initial.font, cols: 200, text, scaled: false, pan: true });
    await expectMountedAfterResume(surface);
    await surface.evaluate((root) => { root.scrollLeft = 160; });
    await expect.poll(async () => (await measure())?.left).toBeGreaterThan(0);
    await fit.click();
    await expect(fit).toHaveAttribute("aria-selected", "true");
    await expect.poll(measure).toMatchObject({ cols: 200, text, scaled: true, fits: true, lastRowVisible: true, left: 0 });
    await wrap.click();
    await expect(wrap).toHaveAttribute("aria-selected", "true");
    await expect.poll(measure).toEqual(initial);
    await original.click();
    await expect.poll(measure).toMatchObject({ left: 160, pan: true, scaled: false });
    await page.setViewportSize({ width: 1600, height: 600 });
    await expect.poll(measure).toMatchObject({ left: 0, fits: true });
    await page.setViewportSize({ width: 360, height: 785 });
    await expect.poll(measure).toMatchObject({ left: 160, pan: true });
    await page.reload();
    await expect(original).toHaveAttribute("aria-selected", "true", { timeout: 15000 });
    await expect.poll(measure).toMatchObject({ left: 0, pan: true, scaled: false });
    expect(execFileSync("tmux", ["display-message", "-p", "-t", sessionName!, "#{pane_width}"], { encoding: "utf8" }).trim()).toBe("200");
  });

  test("one-finger swipes scroll the live pane in each width mode without starting input", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 600 });
    await openTmuxPaneXterm(page, sessionName!);
    const surface = page.getByTestId("tmux-xterm-surface");
    const offset = () => surface.evaluate(() => {
      const buffer = window.__soloTerminal?.buffer.active;
      return buffer?.baseY ? buffer.baseY - buffer.viewportY : -1;
    });
    const cdp = await page.context().newCDPSession(page);
    async function swipe(dx: number, dy: number) {
      const box = await surface.boundingBox();
      if (!box) throw new Error("Missing terminal surface");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      for (let i = -3; i <= 3; i++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: i === -3 ? "touchStart" : "touchMove",
          touchPoints: [{ x: x + dx * i / 6, y: y + dy * i / 6 }],
        });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    try {
      for (const mode of ["wrap", "original", "fit"]) {
        await page.getByTestId("tmux-width-" + mode).click();
        await expect.poll(offset).toBe(0);
        await swipe(0, 144);
        await expect.poll(offset).toBeGreaterThan(0);
        if (mode === "original") {
          const beforePan = await offset();
          await swipe(-144, 0);
          await expect.poll(() => surface.evaluate(root => root.scrollLeft)).toBeGreaterThan(0);
          expect(await offset()).toBe(beforePan);
        }
        await swipe(0, -180);
        await expect.poll(offset).toBe(0);
        await expect(page.getByTestId("tmux-xterm-input")).toHaveCount(0);
      }
    } finally {
      await cdp.detach();
    }
  });

  test("retains the visible history row across widths, rotation and returning to live output", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 600 });
    await openTmuxPaneXterm(page, sessionName!);
    const surface = page.getByTestId("tmux-xterm-surface");
    const top = () => surface.evaluate(() => {
      const term = (window as Window & { __soloTerminal?: import("@xterm/xterm").Terminal }).__soloTerminal;
      const buffer = term?.buffer.active;
      if (!buffer || buffer.baseY === 0) return "";
      return buffer.viewportY === buffer.baseY ? "bottom" : buffer.getLine(buffer.viewportY)?.translateToString(true).slice(0, 7);
    });
    await expect.poll(top).toBe("bottom");
    await surface.evaluate(() => {
      const term = (window as Window & { __soloTerminal: import("@xterm/xterm").Terminal }).__soloTerminal;
      const buf = term.buffer.active;
      const start = Array.from({ length: buf.length }, (_, i) => i)
        .find((i) => buf.getLine(i)?.translateToString(true).startsWith("row-011"));
      if (start === undefined) throw new Error("Missing history row");
      term.scrollToLine(start);
    });
    await expect.poll(top).toBe("row-011");
    for (const mode of ["fit", "original", "wrap"]) {
      await page.getByTestId("tmux-width-" + mode).click();
      await expect.poll(top).toBe("row-011");
    }
    await page.setViewportSize({ width: 640, height: 360 });
    await expect.poll(top).toBe("row-011");
    await page.getByRole("button", { name: "Jump to latest output" }).click();
    await expect.poll(top).toBe("bottom");
    await page.getByTestId("tmux-width-fit").click();
    await expect.poll(top).toBe("bottom");
  });
});
