import { test, expect } from "./fixtures";
import { buildSeededHost } from "./helpers/daemon-registry";

test("Agent Center isolates hosts with identical agent IDs and confirms resume", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const primary = process.env.E2E_SERVER_ID!;
  const port = Number(process.env.E2E_DAEMON_PORT);
  const secondary = [45454, 45455, 45456].find(
    (p) => p !== port && p !== Number(process.env.E2E_METRO_PORT),
  )!;
  const nowIso = new Date().toISOString();
  const hosts = [
    buildSeededHost({ serverId: primary, endpoint: "127.0.0.1:" + port, label: "Studio", nowIso }),
    buildSeededHost({
      serverId: "second-host",
      endpoint: "127.0.0.1:" + secondary,
      label: "Laptop",
      nowIso,
    }),
  ];
  const resumes: string[] = [];
  // Both peers are local Playwright fixtures. No provider process is started.
  for (const [index, host] of hosts.entries()) {
    const address = new RegExp(":" + (index ? secondary : port) + "\\b");
    await page.route(address, (route) => route.abort());
    await page.routeWebSocket(address, (ws) => {
      const send = (type: string, payload: unknown) =>
        ws.send(JSON.stringify({ type: "session", message: { type, payload } }));
      ws.onMessage((raw) => {
        if (typeof raw !== "string") return;
        const envelope = JSON.parse(raw);
        if (envelope.type === "hello") {
          send("status", {
            status: "server_info",
            serverId: host.serverId,
            hostname: host.label,
            capabilities: { agentCenter: true },
            features: { providersSnapshot: true },
          });
          return;
        }
        const request = envelope.message;
        if (!request) return;
        const { requestId } = request;
        const provider = index ? "codex" : "kimi";
        if (request.type === "get_providers_snapshot_request") {
          send("get_providers_snapshot_response", {
            requestId,
            generatedAt: nowIso,
            entries: [{ provider, status: "ready", enabled: true }],
          });
        }
        if (request.type !== "agent_center_request") return;
        if (request.action === "resume") {
          resumes.push(host.serverId + "/" + request.id);
          send("agent_center_response", {
            requestId,
            entries: [],
            error: "Session is already in use",
          });
          return;
        }
        send("agent_center_response", {
          requestId,
          entries: [
            {
              id: "same-id",
              provider,
              source: "process",
              access: index ? "resume" : "observe",
              status: index ? "exited" : "running",
              title: index ? "Review migration" : "Check notes",
              cwd: "/work/" + host.label,
              nativeId: index ? "codex-local-123" : "kimi-local-234",
              pid: 91,
              startedAt: nowIso,
            },
          ],
        });
      });
    });
  }
  await page.goto("/");
  await page.evaluate((registry) => {
    localStorage.setItem("@solo:daemon-registry", JSON.stringify(registry));
    localStorage.setItem(
      "@solo:e2e-disable-default-seed-once",
      localStorage.getItem("@solo:e2e-seed-nonce")!,
    );
  }, hosts);
  await page.goto("/home");
  await page.getByTestId("home-agent-center").click();
  await expect(page.getByText("Check notes", { exact: true })).toBeVisible();
  await expect(page.getByText("Review migration", { exact: true })).toBeVisible();
  await expect(page.getByText("Kimi · Ready", { exact: true })).toBeVisible();
  await expect(page.getByText("View only", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Laptop", exact: true }).click();
  await expect(page.getByText("Check notes", { exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search agents" }).fill("codex-local-123");
  const resume = page.getByRole("button", { name: "Resume", exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await resume.click();
  await expect(resume).toBeEnabled();
  expect(resumes).toEqual([]);
  page.once("dialog", (dialog) => dialog.accept());
  await resume.click();
  await expect(page.getByText("Session is already in use")).toBeVisible();
  expect(resumes).toEqual(["second-host/same-id"]);
  await expect(page.getByText("The app encountered an error")).toHaveCount(0);
});
