import { expect, test, type Page } from "./fixtures";

async function taskFixture(page: Page) {
  const now = new Date().toISOString();
  const task = {
    source: "idea", id: "build", title: "Review failing build", status: "failed", lastStatus: "failed",
    cwd: "/project", provider: "codex", lastAt: now,
  };
  const run = {
    id: "run-7", taskId: task.id, source: "idea", status: "failed", seq: 7,
    scheduledAt: now, startedAt: now, finishedAt: now, summary: "Build failed", provider: "codex",
    attempts: [{ startedAt: now, status: "rejected", feedback: "Integration tests failed" }],
  };
  const tasks = [task,
    { ...task, source: "loop", title: "Codex migration", provider: "kimi", status: "queued", lastStatus: "completed" },
    { ...task, id: "docs", title: "Publish docs", status: "waiting", lastStatus: "", detail: "Waiting for quota reset" }];
  const scheduler = {
    day: now.slice(0, 10), mode: "active", limit: 4, running: 1, waiting: 1, estimatedMicros: 0,
    providers: [{ provider: "codex", limit: 2, running: 1, reserved: 1, dailyLimit: 4, succeeded: 0, failed: 1, recoveries: 0 }],
  };
  const ideas = [{ id: task.id, title: task.title, version: 1, prompt: task.title, createdAt: now, updatedAt: now, runs: [run] }];
  await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage(raw => {
      const req = typeof raw === "string" && raw.startsWith("{") ? JSON.parse(raw).message : null;
      function send(type: string, data: object) {
        ws.send(JSON.stringify({ type: "session", message: { type, payload: {
          requestId: req.requestId, error: null, ...data,
        } } }));
      }
      if (req?.type === "usage/quota/list") {
        send("usage/quota/list/response", { cachedAt: now, snapshots: [
          { provider: "codex", plan: null, quotas: [], fetchedAt: now },
        ] });
      } else if (req?.type === "ideas/request" && (req.action === "home" || req.action === "overview")) {
        send("ideas/response", { tasks, scheduler, ideas: [] });
      } else if (req?.type === "ideas/request" && req.action === "list") {
        send("ideas/response", { ideas });
      } else if (req?.type === "ideas/request" && req.action === "history") {
        send("ideas/response", { history: req.source === "idea" && req.id === task.id ? [run] : [], ideas: [] });
      } else server.send(raw);
    });
  });
  await page.setViewportSize({ width: 360, height: 784 });
}

test("opens just the failed task from Home and retains a local review across reloads", async ({ page }) => {
  await taskFixture(page);
  await page.goto("/");
  await page.getByTestId("home-attention").getByText("Review failing build").click();
  await expect(page.getByTestId("task-row")).toHaveCount(1);
  await page.getByText("Review run", { exact: true }).click();
  await expect(page.getByText("Integration tests failed")).toBeVisible();
  await page.getByText("Mark reviewed").click();
  await expect(page.getByText("Reviewed on this device")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Reviewed on this device")).toBeVisible();
  await expect(page.getByText("Build failed", { exact: true })).toBeVisible();
  await page.getByText("Show all tasks on this host").click();
  await expect(page.getByTestId("task-row")).toHaveCount(3);
});

test("opens provider tasks from Usage without matching a different provider by title", async ({ page }) => {
  await taskFixture(page);
  await page.goto("/usage");
  const link = page.getByTestId("usage-tasks-codex");
  await expect(link).toContainText("Waiting for quota reset");
  await link.click();
  await expect(page.getByTestId("task-row")).toHaveCount(2);
  await expect(page.getByText("Codex migration")).toHaveCount(0);
  await page.getByText("Clear filter").click();
  await expect(page.getByTestId("task-row")).toHaveCount(3);
});
