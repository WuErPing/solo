import { expect, test } from "./fixtures";
import { gotoAppShell } from "./helpers/app";

test("capture an idea, schedule it, then pause, resume and remove it", async ({ page }) => {
  await gotoAppShell(page);
  await page.goto("/ideas");
  await page.getByTestId("idea-new").click();
  await page.getByTestId("idea-title").fill("Review parser");
  await page.getByTestId("idea-prompt").fill("Check the parser for regressions");
  await page.getByTestId("idea-save").click();
  await expect(page.getByText("Review parser", { exact: true })).toBeVisible();
  await page.getByTestId("idea-edit").click();
  const prompt = page.getByTestId("idea-prompt");
  await prompt.focus();
  await prompt.press("Home");
  await prompt.press("Space");
  await prompt.press("Space");
  await prompt.press("End");
  await prompt.press("Enter");
  await page.keyboard.insertText("中间  插入");
  await prompt.press("ArrowLeft");
  await prompt.press("ArrowLeft");
  await prompt.pressSequentially("test  ");
  const typed = "  Check the parser for regressions\n中间  test  插入";
  await expect(prompt).toHaveValue(typed);
  await page.getByTestId("idea-save").click();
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
  await page.getByTestId("idea-title").fill("Review JSON parser");
  await page.getByTestId("idea-save").click();
  await expect(page.getByText("Review JSON parser", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Check only the JSON parser", { exact: true })).toBeVisible();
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
  await expect(page.getByText("Review JSON parser", { exact: true })).toHaveCount(0);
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
  await page.getByTestId("idea-title").fill("Transient outage");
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
  const item = page.getByText("Transient outage", { exact: true });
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
  await page.getByTestId("idea-title").fill("Check CI");
  await page.getByTestId("idea-prompt").fill("Fix CI");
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
  await page.getByTestId("task-row").filter({ hasText: "Check CI" }).click();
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
  await expect(page.getByText("Check CI", { exact: true })).toBeVisible();
});
