// The sidebar counts all panes and Solo agents separately. Tmux agent
// detection belongs to the project's dashboard tabs.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test, expect } from "./fixtures";
import { gotoAppShell } from "./helpers/app";
import { createTempGitRepo } from "./helpers/workspace";
import { archiveAgentFromDaemon, connectArchiveTabDaemonClient, createIdleAgent } from "./helpers/archive-tab";

async function waitForSidebarProject(page: import("@playwright/test").Page, projectName: string) {
  const row = page
    .locator('[data-testid^="sidebar-project-row-"]')
    .filter({ hasText: projectName })
    .first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

test.describe("tmux pane counts in sidebar", () => {
  test.describe.configure({ timeout: 120_000 });

  let repoPath: string;
  let repoCleanup: () => Promise<void>;
  const sessionNames: string[] = [];
  let soloAgentId: string | undefined;

  test.beforeAll(async () => {
    // Create a temp git repo and open it as a project.
    const repo = await createTempGitRepo("solo-pane-counts-");
    repoPath = repo.path;
    repoCleanup = repo.cleanup;

    const client = await connectArchiveTabDaemonClient();
    try {
      const agent = await createIdleAgent(client, { cwd: repoPath, title: "Separate Solo agent" });
      soloAgentId = agent.id;
    } finally {
      await client.close();
    }

    // Create 4 tmux sessions with cwd in the repo.
    // 2 agents (pane title set to known agent names) + 2 regular panes.
    const agentNames = ["claude", "pi"];
    const ts = Date.now();

    for (let i = 0; i < 4; i++) {
      const name = `solo-counts-${ts}-${i}-${process.pid}`;
      sessionNames.push(name);

      execFileSync(
        "tmux",
        ["new-session", "-d", "-s", name, "-n", "main", "-c", repoPath, "sleep", "300"],
        { timeout: 5_000 },
      );

      // For agent sessions, set the pane title to a known agent name.
      if (i < agentNames.length) {
        execFileSync(
          "tmux",
          ["select-pane", "-T", agentNames[i], "-t", `${name}:0.0`],
          { timeout: 5_000 },
        );
      }
    }

  });

  test.afterAll(async () => {
    for (const name of sessionNames) {
      try {
        execFileSync("tmux", ["kill-session", "-t", name], { timeout: 5_000 });
      } catch {
        // Session may already be gone; ignore.
      }
    }
    if (soloAgentId) {
      const client = await connectArchiveTabDaemonClient();
      try {
        await archiveAgentFromDaemon(client, soloAgentId);
      } finally {
        await client.close();
      }
    }
    await repoCleanup();
  });

  test("sidebar counts all four tmux panes independently of Solo agents", async ({ page }) => {
    test.setTimeout(60_000);

    await gotoAppShell(page);
    const projectRow = await waitForSidebarProject(page, path.basename(repoPath));

    // The pane badge should show "4" (2 agents + 2 regular panes = 4 total).
    await expect(projectRow.getByText("4", { exact: true })).toBeVisible({ timeout: 15_000 });

    // Only the separately created Solo agent belongs to the agent badge.
    await expect(projectRow.getByText("1", { exact: true })).toBeVisible();
  });

  test("clicking pane count badge navigates to tmux dashboard with dir filter", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await gotoAppShell(page);
    const projectRow = await waitForSidebarProject(page, path.basename(repoPath));

    // The pane badge is a Pressable containing the pane count "4".
    // Click it to navigate to tmux dashboard with dir filter.
    const paneBadge = projectRow.getByText("4", { exact: true });
    await expect(paneBadge).toBeVisible({ timeout: 15_000 });
    await paneBadge.click();

    // Should navigate to tmux-dashboard with a dir query param.
    await expect(page).toHaveURL(/\/tmux-dashboard/, { timeout: 15_000 });
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(repoPath)), { timeout: 15_000 });

    // The dashboard should show a filter banner with the project path.
    const banner = page.getByTestId("tmux-project-scope");
    await expect(banner).toContainText(path.basename(repoPath), { timeout: 15_000 });
    await expect(page.getByTestId("tmux-tab-agents")).toHaveAccessibleName("Agents (2)");
    await expect(page.getByTestId("tmux-tab-other-panes")).toHaveAccessibleName("Other Panes (2)");
  });
});
