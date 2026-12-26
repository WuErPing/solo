import { execFileSync } from "node:child_process";
import { test, expect } from "./fixtures";

test("tmux keeps pane search local to its tab on phones and wider screens", async ({ page }) => {
  const session = `solo-tabs-${process.pid}-${Date.now()}`;
  execFileSync("tmux", ["new-session", "-d", "-s", session, "-n", "test", "sleep", "120"]);
  try {
    await page.setViewportSize({ width: 360, height: 785 });
    await page.goto("/tmux-dashboard");
    const panes = page.getByTestId("tmux-tab-other-panes");
    await panes.click();
    const search = page.getByTestId("tmux-search");
    await search.fill(session);
    const card = page.getByTestId("tmux-pane-card").filter({ hasText: session });
    await expect(card).toBeVisible();
    await page.getByTestId("tmux-tab-history").click();
    await expect(card).not.toBeVisible();
    await page.getByTestId("tmux-tab-agents").click();
    await expect(page.getByTestId("tmux-tab-agents")).toHaveAttribute("aria-selected", "true");
    await panes.click();
    await expect(search).toHaveValue(session);
    await expect(card).toBeVisible();
    for (const [width, height] of [[320, 780], [780, 360], [1280, 780]]) {
      await page.setViewportSize({ width, height });
      await expect(search).toHaveValue(session);
      await expect(page.getByTestId("tmux-tabs")).toBeInViewport();
      await expect(card).toBeVisible();
      await expect(card.getByTestId("close-session")).toBeInViewport();
      await expect(page.getByTestId("tmux-tab-history")).toBeInViewport();
    }
    await search.fill(session + "-missing");
    await expect(page.getByText("No matching panes")).toBeVisible();
    await page.getByTestId("tmux-clear-filters").click();
    await expect(search).toHaveValue("");
  } finally {
    execFileSync("tmux", ["kill-session", "-t", `=${session}`]);
  }
});
