import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { startupScenario } from "./helpers/startup-dsl";

function getE2EDaemonPort(): string {
  const port = process.env.E2E_DAEMON_PORT;
  if (!port) {
    throw new Error("E2E_DAEMON_PORT is not set.");
  }
  return port;
}

function getE2EServerId(): string {
  const serverId = process.env.E2E_SERVER_ID;
  if (!serverId) {
    throw new Error("E2E_SERVER_ID is not set.");
  }
  return serverId;
}

test.describe("Startup loading presentation", () => {
  test("mobile reconnect keeps connection recovery actions visible", async ({ page }) => {
    const startup = await startupScenario(page)
      .withMobileViewport()
      .withSavedHost({
        serverId: "srv_unreachable_mobile",
        label: "Dev",
        endpoint: "127.0.0.1:45678",
      })
      .openRoot();

    await startup.expectsHome();
    await startup.expectsSavedHostStatus({ label: "Dev" });
    await startup.expectsNoLocalServerStartupCopy();
  });

  test("Home returns from tools, the project workbench and the desktop sidebar", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto("/");
    const home = page.getByTestId("home-screen");
    await expect(home).toBeVisible();
    for (const tool of ["inbox", "usage", "tasks", "settings"]) {
      await page.getByTestId(`home-${tool}`).click();
      await page.getByTestId("header-home").click();
      await expect(home).toBeVisible();
    }
    const projects = page.getByTestId(`home-projects-${getE2EServerId()}`);
    await projects.click();
    await page.getByTestId("workbench-home").click();
    await expect(home).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await projects.click();
    await page.getByTestId("sidebar-home").click();
    await expect(home).toBeVisible();
  });

  test("host menus and global back arrows share a stable touch target", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto("/");
    const home = page.getByTestId("home-screen");
    const menu = page.getByRole("button", { name: "Open menu", exact: true });
    const back = page.getByRole("button", { name: "Back", exact: true });
    const close = page.getByTestId("sidebar-close");
    await page.getByTestId(`home-projects-${getE2EServerId()}`).click();
    await expect(menu).toBeVisible();
    const target = await menu.boundingBox();
    expect(target).toMatchObject({ width: 44, height: 44 });

    for (const tab of ["Projects", "Inbox", "Recent", "Tmux"]) {
      const button = page.getByRole("tab", { name: tab, exact: true });
      await button.click();
      await expect(button).toHaveAttribute("aria-selected", "true");
      await expect(menu).toHaveAccessibleName("Open menu");
      expect(await menu.boundingBox()).toEqual(target);
      const url = page.url();
      await menu.click();
      await expect(close).toBeInViewport();
      await close.click();
      await expect(close).not.toBeInViewport();
      await expect(page).toHaveURL(url);
    }

    await menu.click();
    await page.getByTestId("sidebar-usage").click();
    await expect(page).toHaveURL(/\/h\/[^/]+\/usage$/);
    await expect(menu).toHaveAccessibleName("Open menu");
    expect(await menu.boundingBox()).toEqual(target);

    // Tasks combines schedules and loops and returns via Back.
    await menu.click();
    await page.getByTestId("sidebar-tasks").click();
    await expect(page).toHaveURL(/\/h\/[^/]+\/tasks$/);
    await expect(back).toHaveAccessibleName("Back");
    expect(await back.boundingBox()).toEqual(target);
    await page.getByTestId("header-home").filter({ visible: true }).click();
    await expect(home).toBeVisible();

    for (const tool of ["inbox", "tasks", "usage", "settings"]) {
      await page.getByTestId(`home-${tool}`).click();
      await expect(back).toHaveAccessibleName("Back");
      expect(await back.boundingBox()).toEqual(target);
      await back.click();
      await expect(home).toBeVisible();
    }
  });

  test("desktop Tmux can collapse and reopen the host sidebar", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await page.getByTestId(`home-tmux-${getE2EServerId()}`).click();
    const toggle = page.getByTestId("menu-button");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("sidebar-home")).toBeInViewport();
  });

  test("desktop daemon bootstrap keeps the local server startup copy desktop-only", async ({
    page,
  }) => {
    const startup = await startupScenario(page)
      .withPendingDesktopDaemon()
      .withBlockedPort(getE2EDaemonPort())
      .openRoot();

    await startup.expectsDesktopDaemonStartup();
    await startup.expectsSidebarHidden();
    await startup.expectsNoUndefinedRoute();
  });

  test("host-route refresh does not render route chrome around the bootstrap splash", async ({
    page,
  }) => {
    const serverId = getE2EServerId();
    const startup = await startupScenario(page)
      .withPendingDesktopDaemon()
      .withBlockedPort(getE2EDaemonPort())
      .openHostWorkspace({
        serverId,
        workspaceId: "workspace-1",
      });

    await startup.expectsDesktopDaemonStartup();
    await startup.expectsSidebarHidden();
  });
});
