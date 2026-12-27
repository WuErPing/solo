import { expect, type Locator, type Page } from "@playwright/test";

export async function openTmuxPaneXterm(page: Page, sessionName: string): Promise<void> {
  await page.goto("/tmux-dashboard");
  const card = page.getByTestId("tmux-pane-card").filter({
    has: page.getByText(sessionName, { exact: true }),
  });
  await card.getByTestId("open-xterm-button").click({ timeout: 15_000 });
}

// A quick lookup may finish within one frame. Checking the original DOM node
// catches even a brief unmount that a locator assertion could miss.
export async function expectMountedAfterResume(locator: Locator): Promise<void> {
  const retained = await locator.evaluate(async (element) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(requestAnimationFrame);
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(requestAnimationFrame);
    return element.isConnected;
  });
  expect(retained).toBe(true);
}
