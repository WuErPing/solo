/**
 * E2E test: Verify horizontal scroll toggle on the tmux pane xterm screen.
 *
 * Creates a tmux session with wide content, opens the xterm view, and tests
 * that the Width toggle button cycles through wrap, original and scaled modes.
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, chmod, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, expect } from "./fixtures";
import { expectMountedAfterResume, openTmuxPaneXterm } from "./helpers/tmux-pane";

test.describe("tmux pane horizontal scroll toggle", () => {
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

    // The Width toggle button should be visible.
    const widthToggle = page.getByTestId("tmux-xterm-width-toggle-button");
    await expect(widthToggle).toBeVisible({ timeout: 10_000 });

    const measure = () => surface.evaluate((root) => {
      const term = (window as Window & { __soloTerminal?: import("@xterm/xterm").Terminal }).__soloTerminal;
      if (!term) return null;
      const buffer = term.buffer.active;
      const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true) ?? "");
      const screen = root.querySelector(".xterm-screen") as HTMLElement;
      return { cols: term.cols, font: term.options.fontSize, text: lines.join(""),
        left: root.scrollLeft,
        scaled: screen.getBoundingClientRect().width < screen.offsetWidth - 1,
        pan: getComputedStyle(root).overflowX === "auto" && root.scrollWidth > root.clientWidth,
        fits: screen.getBoundingClientRect().width <= root.clientWidth + 1 };
    });
    const text = "W".repeat(200) + "second line of wide content".padEnd(200, "X");
    await expect(widthToggle).toHaveText("Wrap");
    await expect.poll(measure).toMatchObject({ text, scaled: false, pan: false, fits: true });
    const initial = (await measure())!;
    expect(initial.cols).toBeLessThan(200);
    await page.setViewportSize({ width: 785, height: 360 });
    await expect.poll(async () => (await measure())?.cols).toBeGreaterThan(initial.cols);
    await expect.poll(measure).toMatchObject({ font: initial.font, text, scaled: false, fits: true });
    await page.setViewportSize({ width: 360, height: 785 });
    await expect.poll(measure).toEqual(initial);
    await widthToggle.click();
    await expect(widthToggle).toHaveText("1:1");
    await expect.poll(measure).toMatchObject({ font: initial.font, cols: 200, text, scaled: false, pan: true });
    await expectMountedAfterResume(surface);
    await surface.evaluate((root) => { root.scrollLeft = 160; });
    await expect.poll(async () => (await measure())?.left).toBeGreaterThan(0);
    await widthToggle.click();
    await expect(widthToggle).toHaveText("Fit");
    await expect.poll(measure).toMatchObject({ cols: 200, text, scaled: true, fits: true, left: 0 });
    await widthToggle.click();
    await expect(widthToggle).toHaveText("Wrap");
    await expect.poll(measure).toEqual(initial);
    expect(execFileSync("tmux", ["display-message", "-p", "-t", sessionName!, "#{pane_width}"], { encoding: "utf8" }).trim()).toBe("200");
  });
});
