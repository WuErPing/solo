import { test, expect } from "./fixtures";
import { gotoAppShell } from "./helpers/app";

// The left sidebar only stays mounted on host-scoped routes (/h/:serverId/*).
// Every sidebar destination must therefore navigate to a host-scoped route;
// global routes (/dashboard, /tmux-dashboard, /schedules) unmount the sidebar.
const destinations = [
  {
    testId: "sidebar-sessions",
    urlPattern: /\/h\/[^/]+\/sessions/,
    expectedText: "Recent sessions",
  },
  {
    testId: "sidebar-loops",
    urlPattern: /\/h\/[^/]+\/loops/,
    expectedText: "Loops",
  },
  {
    testId: "sidebar-schedules",
    urlPattern: /\/h\/[^/]+\/schedules/,
    expectedText: "Schedules",
  },
  {
    testId: "sidebar-dashboard",
    urlPattern: /\/h\/[^/]+\/dashboard/,
    expectedText: "Inbox",
  },
  {
    testId: "sidebar-tmux-dashboard",
    urlPattern: /\/h\/[^/]+\/tmux-dashboard/,
    expectedText: "Tmux",
  },
] as const;

test.describe("sidebar screen navigation", () => {
  for (const { testId, urlPattern, expectedText } of destinations) {
    test(`${testId} keeps the sidebar and renders without errors`, async ({ page }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));

      await gotoAppShell(page);

      const button = page.getByTestId(testId).first();
      await expect(button).toBeVisible({ timeout: 10000 });
      await button.click();

      await expect(page).toHaveURL(urlPattern);
      // The sidebar must stay mounted (host-scoped route keeps app chrome).
      await expect(page.getByTestId("sidebar-sessions").first()).toBeVisible();
      // A crashed (blank) page has no rendered content.
      await expect(page.getByText(expectedText, { exact: true }).first()).toBeVisible({
        timeout: 15000,
      });
      expect(pageErrors).toEqual([]);
    });
  }
});

test("phone drawer aligns navigation labels and keeps the Tmux pin independent", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 785 });
  await gotoAppShell(page);
  await expect(page).toHaveURL(/\/h\//);
  await page.getByRole("button", { name: "Open menu", exact: true }).first().click();
  const item = (id: string) => page.getByTestId(`sidebar-${id}`).first();
  const pin = item("toggle-tmux-pin");
  await expect(pin).toBeInViewport();
  const checkRows = async () => {
    const rows = [
      ["home", "Home"],
      ["new-agent", "New agent"],
      ["dashboard", "Inbox"],
      ["sessions", "Recent sessions"],
      ["projects", "Projects"],
      ["tmux-dashboard", "Tmux"],
      ["schedules", "Schedules"],
    ];
    const boxes = await Promise.all(
      rows.map(([id, label]) => item(id).getByText(label, { exact: true }).boundingBox()),
    );
    const left = boxes.map((box) => Math.round(box!.x));
    expect(Math.max(...left) - Math.min(...left)).toBeLessThanOrEqual(1);
    const tmux = await item("tmux-dashboard").boundingBox();
    const toggle = await pin.boundingBox();
    expect(tmux!.x + tmux!.width).toBeLessThanOrEqual(toggle!.x + 1);
    expect(toggle!.height).toBeGreaterThanOrEqual(48);
    expect(toggle!.width).toBeGreaterThanOrEqual(48);
    expect(Math.abs(tmux!.y + tmux!.height / 2 - toggle!.y - toggle!.height / 2)).toBeLessThan(1);
  };
  await expect(async () => checkRows()).toPass({ timeout: 3000 });
  const before = await pin.getAttribute("aria-label");
  await pin.click();
  await expect(pin).toHaveAttribute("aria-label", before === "Pin Tmux" ? "Unpin Tmux" : "Pin Tmux");
  // Pinning moves the row. Wait for its post-layout bounds before comparing both controls.
  await expect(checkRows).toPass({ timeout: 3000 });
});
