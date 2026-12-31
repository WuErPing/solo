import { test, expect } from "./fixtures";
import { startupScenario } from "./helpers/startup-dsl";

test("phone host switches keep the tool, its bottom tabs and the drawer in sync", async ({ page }) => {
  const startup = await startupScenario(page)
    .withMobileViewport()
    .withSavedHost({ serverId: "one", label: "Laptop", endpoint: "127.0.0.1:45678" })
    .withSavedHost({ serverId: "two", label: "Studio", endpoint: "127.0.0.1:45679" })
    .openRoot();
  await startup.expectsHome();
  await page.getByTestId("home-tmux-one").click();
  const title = page.getByTestId("header-host-switcher").filter({ visible: true });
  await expect(title).toContainText("Laptop");
  await title.getByText("Laptop").click();
  await expect(page.getByTestId("switch-host-one")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("switch-host-two")).toHaveAttribute("aria-checked", "false");
  await page.getByTestId("switch-host-two").click();
  await expect(page).toHaveURL(/\/h\/two\/tmux-dashboard$/);
  await expect(title).toContainText("Studio");
  await expect(page.getByTestId("workbench-tmux")).toHaveAttribute("aria-selected", "true");

  for (const [tab, path] of [["recent", "sessions"], ["projects", "open-project"], ["inbox", "dashboard"]]) {
    await page.getByTestId(`workbench-${tab}`).filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(`/h/two/${path}$`));
    await expect(title).toContainText("Studio");
  }
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByTestId("sidebar-host-switcher").click();
  await page.getByTestId("switch-host-one").click();
  await expect(page).toHaveURL(/\/h\/one\/dashboard$/);
  await expect(page.getByTestId("sidebar-close")).not.toBeInViewport();
  await expect(title).toContainText("Laptop");
  await title.click();
  await page.getByTestId("switch-all-hosts").click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(title).toContainText("All hosts");
  await expect(page.getByTestId("header-back").filter({ visible: true })).toBeVisible();
  await title.click();
  await page.getByTestId("switch-host-two").click();
  await expect(page).toHaveURL(/\/h\/two\/dashboard$/);
  await page.getByTestId("workbench-tmux").filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/h\/two\/tmux-dashboard$/);
});

test("desktop Usage can switch from All hosts and back without stacking visits", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("home-usage").click();
  const title = page.getByTestId("header-host-switcher").filter({ visible: true });
  await title.click();
  await page.getByTestId(`switch-host-${process.env.E2E_SERVER_ID}`).click();
  await expect(page).toHaveURL(/\/h\/[^/]+\/usage$/);
  await title.click();
  await page.getByTestId("switch-all-hosts").click();
  await expect(title).toContainText("All hosts");
  await page.getByTestId("header-back").click();
  await expect(page.getByTestId("home-screen")).toBeVisible();
});
