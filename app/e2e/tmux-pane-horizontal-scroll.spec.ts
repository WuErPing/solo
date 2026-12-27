/**
 * E2E test: Verify horizontal scroll toggle on the tmux pane xterm screen.
 *
 * Creates a tmux session with wide content, opens the xterm view, and tests
 * that the Width toggle button switches between fit and original modes.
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

  test("Width toggle switches between fit and original modes", async ({ page }) => {
    test.setTimeout(60_000);

    await openTmuxPaneXterm(page, sessionName!);

    // Wait for the xterm surface to appear.
    const surface = page.getByTestId("tmux-xterm-surface");
    await expect(surface).toBeVisible({ timeout: 15_000 });

    // The Width toggle button should be visible.
    const widthToggle = page.getByTestId("tmux-xterm-width-toggle-button");
    await expect(widthToggle).toBeVisible({ timeout: 10_000 });

    await expect(widthToggle).toHaveText("1:1");
    await widthToggle.click();
    await expect(widthToggle).toHaveText("Fit");
    await expectMountedAfterResume(surface);
    await expect(widthToggle).toHaveText("Fit");
    await widthToggle.click();
    await expect(widthToggle).toHaveText("1:1");
  });
});
