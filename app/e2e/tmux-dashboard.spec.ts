import { execFileSync } from "node:child_process";
import { test, expect } from "./fixtures";

test("late status lines and activity polls keep visible panes in place", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  let changeActivity = false;
  let release!: () => void;
  const allowStatus = new Promise<void>(resolve => { release = resolve; });
  await page.routeWebSocket(new RegExp(`:${process.env.E2E_DAEMON_PORT}\\b`), ws => {
    const server = ws.connectToServer();
    ws.onMessage(async raw => {
      const req = typeof raw === "string" && raw.startsWith("{") ? JSON.parse(raw).message : null;
      function reply(data: object) {
        ws.send(JSON.stringify({ type: "session", message: {
          type: req.type + "/response", payload: { requestId: req.requestId, error: null, ...data },
        } }));
      }
      if (req?.type === "tmux/list_agents") {
        reply({ agents: Array.from({ length: 12 }, (_, i) => ({
          sessionName: "dev-" + i, windowName: "main", paneId: "%" + i, paneIndex: 0,
          panePid: 2000 + i, agentName: "claude", currentCmd: "claude", workingDir: "/repo",
          lastContentChange: i === 1 && changeActivity ? 120 : 100 - i,
          activity: i === 1 && changeActivity ? "busy" : "idle",
        })) });
      } else if (req?.type === "tmux/status_line") {
        await allowStatus;
        const sessions: string[] = req.sessions ?? [req.sessionId];
        reply({ statusLeft: "", statusCenter: "", statusRight: "Preview " + req.sessionId,
          rightBySession: Object.fromEntries(sessions.map(s => [s, "Preview " + s])) });
      } else server.send(raw);
    });
  });
  await page.goto("/tmux-dashboard");
  const cards = page.getByTestId("tmux-pane-card");
  const second = cards.filter({ hasText: "PID:2001" });
  await expect(second).toBeInViewport();
  const before = await second.boundingBox();
  changeActivity = true;
  release();
  await expect(second).toContainText("Preview dev-1");
  await expect(second).toContainText("busy");
  await expect(cards.first()).toContainText("PID:2000");
  expect(await second.boundingBox()).toEqual(before);
});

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
