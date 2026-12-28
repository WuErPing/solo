import { expect, test } from "./fixtures";
import { gotoAppShell } from "./helpers/app";
import { connectArchiveTabDaemonClient } from "./helpers/archive-tab";
import { createTempGitRepo } from "./helpers/workspace";

test("capture an idea, schedule it, then pause, resume and remove it", async ({ page }) => {
  await gotoAppShell(page);
  await page.goto("/ideas");
  await page.getByTestId("idea-new").click();
  const prompt = page.getByTestId("idea-prompt");
  await expect(prompt).toBeVisible();
  await expect(page.getByTestId("idea-title")).toHaveCount(0);
  await prompt.fill("  \n ");
  await expect(page.getByTestId("idea-save")).toBeDisabled();
  await prompt.fill("Check the parser for regressions");
  await page.getByTestId("idea-save").click();
  const content = page.getByTestId("idea-content");
  await expect(content).toHaveText("Check the parser for regressions");
  await page.getByTestId("idea-edit").click();
  await expect(page.getByTestId("idea-title")).toHaveCount(0);
  await prompt.focus();
  await prompt.press("Home");
  await prompt.press("Space");
  await prompt.press("Space");
  await prompt.press("End");
  await prompt.press("Enter");
  await prompt.press("Enter");
  await page.keyboard.insertText("中间  插入");
  await prompt.press("ArrowLeft");
  await prompt.press("ArrowLeft");
  await prompt.pressSequentially("test  ");
  const typed = "  Check the parser for regressions\n\n中间  test  插入";
  await expect(prompt).toHaveValue(typed);
  await page.getByTestId("idea-save").click();
  await expect(content).toHaveText(/^Check the parser for regressions\n中间  test  插入$/);
  await content.click();
  await expect(content).toHaveJSProperty("textContent", typed);
  await content.click();
  await page.getByTestId("idea-edit").click();
  await expect(prompt).toHaveValue(typed);
  await prompt.fill("Check the parser for regressions in this project");
  await page.getByTestId("idea-save").click();
  await expect(page.getByText("Check the parser for regressions in this project")).toBeVisible();
  await page.getByTestId("idea-schedule").click();
  await page.getByTestId("idea-cwd").fill("/tmp");
  await page.getByTestId("idea-repeat-daily").click();
  await page.getByTestId("idea-submit").click();
  await expect(page.getByTestId("idea-pause")).toBeVisible();
  await page.getByTestId("idea-edit").click();
  await expect(page.getByTestId("idea-prompt")).toHaveValue(
    "Check the parser for regressions in this project",
  );
  await page.getByTestId("idea-prompt").fill("Check only the JSON parser");
  await page.getByTestId("idea-save").click();
  await expect(page.getByText("Check only the JSON parser", { exact: true })).toBeVisible();
  await expect(page.getByText(/Daily.*Auto/)).toBeVisible();
  await page.getByTestId("idea-pause").click();
  await expect(page.getByTestId("idea-resume")).toBeVisible();
  await expect(page).toHaveURL(/\/tasks\?/);
  await page.getByTestId("idea-edit").click();
  await prompt.fill("Review JSON parser\nCheck only the JSON parser");
  await page.getByTestId("idea-save").click();
  await expect(page.getByTestId("idea-content")).toHaveText("Review JSON parser\nCheck only the JSON parser");
  await page.reload();
  await expect(page.getByTestId("idea-content")).toHaveText("Review JSON parser\nCheck only the JSON parser");
  await expect(page.getByTestId("tasks-all")).toHaveAttribute("aria-selected", "true");
  await page.getByTestId("idea-resume").click();
  await expect(page.getByTestId("idea-pause")).toBeVisible();
  await page.getByTestId("idea-cancel").click();
  await page.getByTestId("idea-confirm").click();
  await page.getByTestId("ideas-inbox").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("idea-schedule").click();
  await page.getByTestId("idea-cwd").fill("/tmp");
  await page.getByTestId("idea-provider-codex").click();
  await page.getByTestId("idea-submit").click();
  await expect(page.getByTestId("idea-pause")).toBeVisible();
  await expect(page.getByText(/Once.*Codex/)).toBeVisible();
  await page.getByTestId("ideas-inbox").click();
  await page.getByTestId("idea-edit").click();
  await page.getByTestId("idea-prompt").fill("Review JSON parser tests");
  await page.getByTestId("idea-save").click();
  await expect(page.getByText("Review JSON parser tests", { exact: true })).toBeVisible();
  await expect(page.getByText(/Once.*Codex/)).toBeVisible();
  await page.getByTestId("idea-cancel").click();
  await page.getByTestId("idea-confirm").click();
  await page.getByTestId("idea-delete").click();
  await page.getByTestId("idea-confirm").click();
  await expect(page.getByText("Review JSON parser tests", { exact: true })).toHaveCount(0);
});

test("an interrupted draft survives host retries and can be saved after reconnect", async ({ page }) => {
  let blocked = false;
  let failedAttempts = 0;
  let disconnect: () => Promise<void> = async () => { throw new Error("No test socket"); };
  await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), async (ws) => {
    if (blocked) {
      failedAttempts++;
      await ws.close({ code: 1012, reason: "Test outage" });
      return;
    }
    const server = ws.connectToServer();
    disconnect = async () => {
      await ws.close({ code: 1012, reason: "Test interruption" });
      await server.close();
    };
  });
  await gotoAppShell(page);
  await page.goto("/ideas");
  await page.getByTestId("idea-new").click();
  const prompt = page.getByTestId("idea-prompt");
  const save = page.getByTestId("idea-save");
  await prompt.fill("Keep my instructions");
  await expect(save).toBeEnabled();
  blocked = true;
  await disconnect();
  await expect(save).toBeDisabled();
  await expect.poll(() => failedAttempts).toBeGreaterThan(0);
  await expect(page.getByText(/Host offline/)).toHaveCount(0);
  await prompt.fill("Keep my  edited instructions");
  await expect(page.getByText(/Your draft is still here/)).toBeVisible();
  await expect(page.getByText(/Host offline/)).toHaveCount(0);
  blocked = false;
  await expect(save).toBeEnabled();
  await expect(prompt).toHaveValue("Keep my  edited instructions");
  await expect(page.getByText(/Your draft is still here/)).toHaveCount(0);
  await save.click();
  const item = page.getByText("Keep my edited instructions", { exact: true });
  await expect(item).toBeVisible();
  await page.getByTestId("idea-delete").click();
  await page.getByTestId("idea-confirm").click();
  await expect(item).toHaveCount(0);
});

test("task queue shows each run's saved report, original output and legacy gaps", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const at = "2026-12-26T16:00:00Z";
  const run = {
    provider: "codex", status: "completed", scheduledAt: at, startedAt: at,
    finishedAt: "2026-12-26T16:00:05Z",
  };
  await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (typeof message === "string" && message.includes("ideas/response")) {
        const envelope = JSON.parse(message);
        if (envelope.message?.type === "ideas/response") {
          envelope.message.payload.tasks = [{id:"review",source:"idea",title:"Review",provider:"codex",cwd:"/new",status:"completed",lastAt:at,summary:"12 tests passed"}];
          envelope.message.payload.ideas = [{
            id: "review", version: 3, title: "Review", prompt: "New instructions",
            createdAt: at, updatedAt: at,
            task: { status: "completed", plan: {
              cwd: "/new", provider: "auto", reserve: 20, zone: "UTC",
              date: "2026-12-26", start: "16:00", end: "17:00", repeat: "once",
            } },
            runs: [
              { ...run, instructions: "Original instructions", cwd: "/old",
                description: "Checked parser changes", summary: "12 tests passed",
                output: "Verbose original output\n" + "log line\n".repeat(180) + "End of report" },
              { ...run, startedAt: "2026-12-25T16:00:00Z", provider: "kimi", status: "failed", error: "Login expired" },
              { ...run, startedAt: "2026-12-24T16:00:00Z", provider: "kimi" },
            ],
          }];
          ws.send(JSON.stringify(envelope));
          return;
        }
      }
      ws.send(message);
    });
  });
  await gotoAppShell(page);
  await page.goto("/ideas?tab=tasks");
  await expect(page.getByText("12 tests passed", { exact: true })).toBeVisible();
  await page.getByTestId("task-row").click();
  await page.getByTestId("idea-run-history").click();
  await expect(page.getByText("Checked parser changes")).toBeVisible();
  await expect(page.getByText(/5s$/).first()).toBeVisible();
  await expect(page.getByText("Login expired", { exact: true })).toBeVisible();
  await expect(page.getByText(/No result was saved/)).toBeVisible();
  await expect(page.getByText(/Verbose original output/)).toHaveCount(0);
  await page.getByTestId("idea-run-details").first().click();
  await expect(page.getByText("Original instructions")).toBeVisible();
  await expect(page.getByText(/Verbose original output/)).toBeVisible();
  await expect(page.getByText("/old", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 800, height: 360 });
  const output = page.getByText(/End of report$/);
  await output.evaluate((node) => node.scrollIntoView({ block: "end" }));
  await expect(output).toBeInViewport();
  await expect.poll(() => output.evaluate((node) => Math.ceil(node.getBoundingClientRect().bottom)))
    .toBeLessThanOrEqual(361);
  await page.getByTestId("idea-run-details").first().click();
  await expect(output).toHaveCount(0);
  await page.getByTestId("idea-run-history").click();
  await expect(page.getByText(/Verbose original output/)).toHaveCount(0);
});

test("create a verified task, edit its cadence while paused, and keep its idea", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoAppShell(page);
  await page.goto("/tasks");
  await page.getByTestId("task-new").click();
  await expect(page.getByTestId("idea-title")).toHaveCount(0);
  await page.getByTestId("idea-prompt").fill("Check CI\nFix CI");
  await page.getByTestId("idea-cwd").fill("/tmp");
  await page.getByTestId("idea-repeat-cron").click();
  await page.getByTestId("task-cron").fill("0 9 * * 1-5");
  await page.getByTestId("idea-execution-verify").click();
  await page.getByTestId("idea-save").click();
  await expect(page.getByText(/Enter a verification command/)).toBeVisible();
  await page.getByTestId("idea-provider-kimi").click();
  await page.getByText("Advanced options", { exact: true }).click();
  await page.getByTestId("idea-mode-plan").click();
  await expect(page.getByTestId("idea-mode-acceptEdits")).toHaveCount(0);
  await page.getByTestId("task-check").fill("true");
  await page.getByTestId("idea-save").click();
  await page.getByTestId("tasks-scheduled").click();
  const task = page.getByTestId("task-row").filter({ hasText: "Check CI" });
  await expect(task).not.toContainText("Fix CI");
  await task.click();
  await expect(page.getByTestId("idea-content")).toHaveText("Check CI\nFix CI");
  await expect(page.getByText(/Cron.*Verify/)).toBeVisible();
  await page.getByTestId("idea-pause").click();
  await expect(page.getByTestId("idea-resume")).toBeVisible();
  await page.getByTestId("task-edit-plan").click();
  await expect(page.getByTestId("idea-mode-plan")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("idea-repeat-interval").click();
  await page.getByTestId("task-interval").fill("30");
  await page.getByTestId("idea-submit").click();
  await expect(page.getByText(/Every 30 min.*Verify/)).toBeVisible();
  await expect(page.getByTestId("idea-resume")).toBeVisible();
  await page.getByTestId("idea-cancel").click();
  await page.getByTestId("idea-confirm").click();
  await expect(page.getByTestId("task-row").filter({ hasText: "Check CI" })).toHaveCount(0);
  await page.getByTestId("ideas-inbox").click();
  await expect(page.getByTestId("idea-content")).toHaveText("Check CI\nFix CI");
});

test("run once opens the live Agent and keeps the same conversation accessible from history", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const repo = await createTempGitRepo("idea-agent-");
  const client = await connectArchiveTabDaemonClient();
  try {
    await client.openProject(repo.path);
    const agent = await client.createAgent({
      provider: "mock", cwd: repo.path, title: "Check files", model: "mock", modeId: "default",
      initialPrompt: "Check files",
    });
    const at = new Date().toISOString();
    const draft = { id: "live", title: "Check files", prompt: "Check files", version: 1, createdAt: at, updatedAt: at, runs: [] };
    let submissions = 0;
    let plan: Record<string, unknown> | undefined;
    let finished = false;
    // Only the queue is simulated. The workspace, agent and conversation are real test-host data.
    await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (typeof message !== "string" || !message.includes("ideas/request")) return server.send(message);
        const request = JSON.parse(message).message;
        if (request.plan) {
          submissions++;
          plan = request.plan;
        }
        const status = finished ? "completed" : "running";
        const item = !submissions ? draft : {
          ...draft, version: finished ? 4 : 3,
          task: { plan, status },
          runs: [{ scheduledAt: at, startedAt: at, agentId: agent.id, status, provider: "codex", summary: finished ? "Done" : undefined }],
        };
        ws.send(JSON.stringify({ type: "session", message: { type: "ideas/response", payload: {
          requestId: request.requestId, ideas: [item], error: null,
        } } }));
      });
    });
    await gotoAppShell(page);
    await page.goto("/ideas");
    await page.getByTestId("idea-run").click();
    await page.getByTestId("idea-cwd").fill(repo.path);
    await page.getByTestId("idea-submit").click();
    await expect(page.getByText("Mock response to: Check files", { exact: true }).first()).toBeVisible();
    const composer = page.getByRole("textbox", { name: "Message agent..." });
    await composer.fill("Continue the review");
    await composer.press("Enter");
    const reply = page.getByText("Mock response to: Continue the review", { exact: true }).first();
    await expect(reply).toBeVisible();
    finished = true;
    await page.goto("/ideas");
    await page.getByTestId("idea-run-history").click();
    await page.getByTestId("idea-open-agent").click();
    await expect(reply).toBeVisible();
    expect(submissions).toBe(1);
  } finally {
    await client.close();
    await repo.cleanup();
  }
});

test("run an existing idea once, read the result in place and keep scheduling separate", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Exercise the real client and polling loop without spending provider quota.
  const at = "2026-12-27T02:00:00Z";
  const draft = {
    id: "one-off", title: "Review lab", prompt: "List uncovered cases",
    version: 1, createdAt: at, updatedAt: at, runs: [],
  };
  const plans: Record<string, unknown>[] = [];
  await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = typeof message === "string" && message.includes("ideas/request")
        ? JSON.parse(message).message
        : null;
      if (request?.type !== "ideas/request") return server.send(message);
      if (request.plan) plans.push(request);
      // Ask the test host for a harmless list and substitute the matching response below.
      server.send(JSON.stringify({type:"session",message:{ type:"ideas/request",action:"list",requestId:request.requestId }}));
    });
    server.onMessage((message) => {
      if (typeof message !== "string" || !message.includes("ideas/response")) return ws.send(message);
      const envelope = JSON.parse(message);
      const payload = envelope.message.payload;
      const submitted = plans[0];
      const queued = submitted?.requestId === payload.requestId;
      payload.ideas = !submitted ? [draft] : [{
        ...draft, version: queued ? 2 : 4,
        task: { plan: submitted.plan, status: queued ? "queued" : "completed" },
        runs: queued ? [] : [{
          startedAt: at, scheduledAt: at, finishedAt: at, provider: "codex", status: "completed",
          agentId: "completed-agent", summary: "Two coverage gaps", output: "Paths and ranges need tests.",
        }],
      }];
      ws.send(JSON.stringify(envelope));
    });
  });
  await gotoAppShell(page);
  await page.goto("/ideas");
  await page.getByTestId("idea-run").click();
  await expect(page.getByTestId("idea-date")).toHaveCount(0);
  await expect(page.getByTestId("idea-repeat-daily")).toHaveCount(0);
  await page.getByTestId("idea-cwd").fill("~/code/example/apps/lab");
  await page.getByTestId("idea-provider-codex").click();
  await page.getByTestId("idea-submit").click();
  await expect(page.getByText("Two coverage gaps", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/ideas/);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatchObject({
    action: "plan", id: draft.id, version: 1,
    plan: { repeat: "now", cwd: "~/code/example/apps/lab", provider: "codex", agentSession: true },
  });
  await expect(page.getByTestId("idea-open-agent")).toBeVisible();
  await page.getByTestId("idea-view-result").click();
  await expect(page.getByText("Paths and ranges need tests.")).toBeVisible();
  await expect(page.getByTestId("idea-run")).toHaveText("Run again");
  await page.getByTestId("idea-schedule").click();
  await expect(page.getByTestId("idea-date")).toBeVisible();
  expect(plans).toHaveLength(1);
});
