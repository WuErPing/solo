import { test, expect, type Page } from "./fixtures";

// Keep the real host connection and refresh lifecycle. Only replace quota
// readings so this test needs no external subscriptions or credentials.
async function usageFixture(page: Page, holdFinal?: Promise<void>) {
  await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage(async (raw) => {
      const request = typeof raw === "string" && raw.includes("usage/quota/list")
        ? JSON.parse(raw).message : null;
      if (request?.type !== "usage/quota/list") {
        server.send(raw);
        return;
      }
      const reply = (providers: string[], partial: boolean) => {
        const now = new Date().toISOString();
        ws.send(JSON.stringify({
          type: "session",
          message: {
            type: "usage/quota/list/response",
            payload: {
              requestId: request.requestId, error: null, cachedAt: now,
              ...(partial ? { partial: true } : { errors: { qoder: "Sign in again" } }),
              snapshots: providers.map((provider) => ({ provider, plan: null, quotas: [], fetchedAt: now })),
            },
          },
        }));
      };
      if (holdFinal && request.stream) {
        reply(["codex"], true);
        await holdFinal;
      }
      reply(["codex", "deepseek", "kimi", "xiaomimimo"], false);
    });
  });
}

test("shows the first quota card while another provider is still loading", async ({ page }) => {
  const gate = Promise.withResolvers<void>();
  await usageFixture(page, gate.promise);
  await page.setViewportSize({ width: 360, height: 785 });
  await page.goto("/usage");
  const first = page.getByTestId("usage-card-codex");
  const later = page.getByTestId("usage-card-kimi");
  try {
    await expect(first).toBeVisible({ timeout: 18_000 });
    await expect(page.getByText("Loading usage...")).not.toBeVisible();
    await expect(later).not.toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(later).toBeVisible();
  await expect(first).toBeVisible();
  await expect(page.getByTestId("usage-card-qoder")).toBeVisible();
});

test("arranges quota cards directly and shares preferences between host and dashboard", async ({ page }) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 360, height: 785 });
  await usageFixture(page);
  await page.goto("/usage");
  const order = () => page.locator('[data-testid^="usage-card-"]:visible')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")!.slice("usage-card-".length)));
  const defaults = ["codex", "kimi", "deepseek", "qoder", "xiaomimimo"];
  await expect.poll(order, { timeout: 18_000 }).toEqual(defaults);
  const drag = async (from: string, to: string) => {
    const handle = page.getByTestId("usage-drag-" + from);
    const target = page.getByTestId("usage-drag-" + to);
    await expect(handle).toHaveCSS("cursor", "grab");
    await expect(handle).toHaveCSS("touch-action", "none");
    await handle.hover();
    const start = (await handle.boundingBox())!;
    const end = (await target.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(start.x + 15, start.y + 8, { steps: 5 });
    await page.mouse.move(end.x + 15, end.y + 10, { steps: 18 });
    await page.mouse.up();
  };
  await drag("deepseek", "codex");
  await expect.poll(order).toEqual(["deepseek", "codex", "kimi", "qoder", "xiaomimimo"]);
  // dnd-kit suppresses the synthetic click immediately following a pointer drop.
  await page.getByTestId("usage-edit").click({ delay: 100 });
  await expect(page.getByTestId("usage-editor")).toBeVisible();
  await drag("kimi", "codex");
  await page.getByTestId("usage-pin-qoder").click({ delay: 100 });
  await page.getByTestId("usage-hide-deepseek").click();
  await page.getByTestId("usage-done").click();
  const changed = ["qoder", "kimi", "codex", "xiaomimimo"];
  await expect.poll(order).toEqual(changed);
  await page.getByTestId("usage-refresh-button").click();
  await expect(page.getByTestId("usage-refresh-button")).toBeEnabled();
  await expect.poll(order).toEqual(changed);
  await page.reload();
  await expect.poll(order, { timeout: 15_000 }).toEqual(changed);
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect.poll(order).toEqual(changed);
  await page.goto(`/h/${process.env.E2E_SERVER_ID}/usage`);
  await expect.poll(order, { timeout: 15_000 }).toEqual(changed);
  await page.getByTestId("usage-edit").click();
  await page.getByTestId("usage-show-deepseek").click();
  await page.getByTestId("usage-pin-qoder").click();
  await page.getByTestId("usage-done").click();
  await expect.poll(order).toEqual(["deepseek", "kimi", "codex", "qoder", "xiaomimimo"]);
  await page.getByTestId("usage-edit").click();
  await page.getByTestId("usage-reset").click();
  await page.getByTestId("usage-done").click();
  await expect.poll(order).toEqual(defaults);
});
