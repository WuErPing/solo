import { execSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect } from "./fixtures";
import { gotoAppShell } from "./helpers/app";
import { createTempGitRepo } from "./helpers/workspace";
import { expectWorkspaceHeader } from "./helpers/workspace-ui";
import { connectWorkspaceSetupClient, getCurrentWorkspaceIdFromRoute } from "./helpers/workspace-setup";

function getServerId(): string {
  const serverId = process.env.E2E_SERVER_ID;
  if (!serverId) {
    throw new Error("E2E_SERVER_ID is not set (expected from Playwright globalSetup).");
  }
  return serverId;
}

function getWorkspaceRowTestId(workspaceId: string): string {
  return `sidebar-workspace-row-${getServerId()}:${workspaceId}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function setGitHubRemote(repoPath: string): void {
  execSync("git remote set-url origin https://github.com/test-owner/test-repo.git", {
    cwd: repoPath,
    stdio: "ignore",
  });
}

async function createTempDirectory(prefix = "solo-e2e-dir-") {
  const tempRoot = process.platform === "win32" ? tmpdir() : await realpath("/tmp");
  const dirPath = await mkdtemp(path.join(tempRoot, prefix));
  await writeFile(path.join(dirPath, "README.md"), "# Temp Directory\n");
  return {
    path: dirPath,
    cleanup: async () => {
      await rm(dirPath, { recursive: true, force: true });
    },
  };
}

async function openProjectViaDaemon(
  client: Awaited<ReturnType<typeof connectWorkspaceSetupClient>>,
  cwd: string,
): Promise<{ id: string; name: string }> {
  const result = await client.openProject(cwd);
  if (!result.workspace || result.error) {
    throw new Error(result.error ?? `Failed to open project ${cwd}`);
  }
  return {
    id: String(result.workspace.id),
    name: result.workspace.name,
  };
}

async function openWorkspaceFromSidebar(
  page: import("@playwright/test").Page,
  workspaceId: string,
) {
  const row = page.getByTestId(getWorkspaceRowTestId(workspaceId));
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page).toHaveURL(/\/workspace\//, { timeout: 30_000 });
  return row;
}

async function waitForSidebarProject(page: import("@playwright/test").Page, projectName: string) {
  const row = page
    .getByRole("button", {
      name: new RegExp(escapeRegex(projectName), "i"),
    })
    .first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

async function waitForSidebarWorkspace(page: import("@playwright/test").Page, workspaceId: string) {
  const row = page.getByTestId(getWorkspaceRowTestId(workspaceId));
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

test.describe("Sidebar workspace list", () => {
  test("Projects and the phone drawer list the same projects in the same order", async ({ page }) => {
    const client = await connectWorkspaceSetupClient();
    const directories = [];
    const ids: string[] = [];
    try {
      for (let index = 0; index < 6; index++) {
        const directory = await createTempDirectory(`000-projects-${index}-`);
        directories.push(directory);
        ids.push((await openProjectViaDaemon(client, directory.path)).id);
      }
      await page.setViewportSize({ width: 360, height: 785 });
      await gotoAppShell(page);
      const list = page.getByTestId(/^open-project-row-/);
      const drawer = page.getByTestId(/^sidebar-project-row-/);
      const names = directories.map(({ path: dir }) => path.basename(dir));
      const labels = (texts: string[]) => texts.flatMap((text) => names.filter((name) => text.includes(name)));
      await expect.poll(async () => labels(await list.allTextContents())).toEqual(names);
      const title = await page.getByText(/^Projects \(\d+\)$/).first().innerText();
      await page.getByRole("button", { name: "Open menu", exact: true }).click();
      await expect(page.getByTestId("sidebar-projects")).toHaveAccessibleName(title);
      await expect.poll(async () => labels(await drawer.allTextContents())).toEqual(names);
      await page.getByTestId("sidebar-projects").click();
      await list.filter({ hasText: names[5] }).click();
      await expect(page).toHaveURL(/\/workspace\//);
      expect(await getCurrentWorkspaceIdFromRoute(page)).toBe(ids[5]);
    } finally {
      try {
        for (const id of ids) await client.removeProject([id]);
      } finally {
        await client.close();
        await Promise.all(directories.map((directory) => directory.cleanup()));
      }
    }
  });

  test("project with GitHub remote shows owner/repo name in sidebar", async ({ page }) => {
    const client = await connectWorkspaceSetupClient();
    const repo = await createTempGitRepo("sidebar-remote-", { withRemote: true });

    try {
      setGitHubRemote(repo.path);
      const workspace = await openProjectViaDaemon(client, repo.path);
      await gotoAppShell(page);
      await waitForSidebarProject(page, "test-owner/test-repo");
      await waitForSidebarWorkspace(page, workspace.id);

      const projectRow = page
        .locator('[data-testid^="sidebar-project-row-"]')
        .filter({ hasText: "test-owner/test-repo" })
        .first();

      await expect(projectRow).toBeVisible({ timeout: 30_000 });
      await expect(projectRow).not.toContainText(path.basename(repo.path));
    } finally {
      await client.close();
      await repo.cleanup();
    }
  });

  test("project shows workspace under it", async ({ page }) => {
    const client = await connectWorkspaceSetupClient();
    const repo = await createTempGitRepo("sidebar-workspace-under-project-");

    try {
      const workspace = await openProjectViaDaemon(client, repo.path);
      await gotoAppShell(page);

      await waitForSidebarProject(page, path.basename(repo.path));
      await waitForSidebarWorkspace(page, workspace.id);
    } finally {
      await client.close();
      await repo.cleanup();
    }
  });

  test("non-git project shows directory name", async ({ page }) => {
    const client = await connectWorkspaceSetupClient();
    const project = await createTempDirectory("sidebar-directory-");

    try {
      await openProjectViaDaemon(client, project.path);
      await gotoAppShell(page);

      const projectRow = await waitForSidebarProject(page, path.basename(project.path));
      await expect(projectRow).toContainText(path.basename(project.path));
    } finally {
      await client.close();
      await project.cleanup();
    }
  });

  test("workspace header shows correct title and subtitle", async ({ page }) => {
    const client = await connectWorkspaceSetupClient();
    const repo = await createTempGitRepo("sidebar-header-", { withRemote: true });

    try {
      setGitHubRemote(repo.path);
      const workspace = await openProjectViaDaemon(client, repo.path);
      await gotoAppShell(page);
      await waitForSidebarProject(page, "test-owner/test-repo");
      await waitForSidebarWorkspace(page, workspace.id);
      await openWorkspaceFromSidebar(page, workspace.id);

      await expectWorkspaceHeader(page, {
        title: workspace.name,
        subtitle: "test-owner/test-repo",
      });
    } finally {
      await client.close();
      await repo.cleanup();
    }
  });

  test("git project shows branch name in workspace row", async ({ page }) => {
    const client = await connectWorkspaceSetupClient();
    const repo = await createTempGitRepo("sidebar-branch-");

    try {
      const workspace = await openProjectViaDaemon(client, repo.path);
      await gotoAppShell(page);
      await waitForSidebarProject(page, path.basename(repo.path));

      expect(workspace.name).toBe("main");
      await expect(await waitForSidebarWorkspace(page, workspace.id)).toContainText("main");
    } finally {
      await client.close();
      await repo.cleanup();
    }
  });
});
