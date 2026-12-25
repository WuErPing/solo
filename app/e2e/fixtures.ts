import { test as base, expect, type Page } from "@playwright/test";
import { buildCreateAgentPreferences, buildSeededHost } from "./helpers/daemon-registry";

// Extend base test to provide dynamic baseURL from global-setup
const test = base.extend({
  // A shared module is cached between spec files in a Playwright worker.
  // A page fixture seeds every file, even when its suite was not the first
  // one to import this module.
  page: async ({ page }, provide, testInfo) => {
    const entries = await setupTestPage(page);
    await provide(page);
    if (entries.length && testInfo.status !== testInfo.expectedStatus) {
      await testInfo.attach("browser-console", {
        body: entries.join("\n"),
        contentType: "text/plain",
      });
    }
  },
  baseURL: async ({}, provide) => {
    const metroPort = process.env.E2E_METRO_PORT;
    if (!metroPort) {
      throw new Error("E2E_METRO_PORT not set - globalSetup must run first");
    }
    await provide(`http://localhost:${metroPort}`);
  },
});

async function setupTestPage(page: Page) {
  const daemonPort = process.env.E2E_DAEMON_PORT;
  const metroPort = process.env.E2E_METRO_PORT;
  if (!daemonPort) {
    throw new Error(
      "E2E_DAEMON_PORT is not set. Refusing to run e2e against the default daemon (e.g. localhost:17612). " +
        "Ensure Playwright `globalSetup` starts the e2e daemon and exports E2E_DAEMON_PORT.",
    );
  }
  if (daemonPort === "6767" || daemonPort === "17612") {
    throw new Error(
      "E2E_DAEMON_PORT matches a default host. Refusing to run e2e against the default local daemon. " +
        "Fix Playwright globalSetup to start an isolated test daemon and export its port.",
    );
  }
  if (!metroPort) {
    throw new Error(
      "E2E_METRO_PORT is not set. Ensure Playwright `globalSetup` starts Metro and exports E2E_METRO_PORT.",
    );
  }

  // Hard guardrail: never allow tests to hit the developer's default daemon.
  // This blocks both HTTP and WS attempts to both default ports (before any navigation).
  await page.route(/:(?:6767|17612)\b/, (route) => route.abort());
  await page.routeWebSocket(/:(?:6767|17612)\b/, async (ws) => {
    await ws.close({ code: 1008, reason: "Blocked connection to the default host during e2e." });
  });

  const entries: string[] = [];

  page.on("console", (message) => {
    entries.push(`[console:${message.type()}] ${message.text()}`);
  });

  page.on("pageerror", (error) => {
    entries.push(`[pageerror] ${error.message}`);
  });

  const nowIso = new Date().toISOString();
  const seedNonce = Math.random().toString(36).slice(2);
  const serverId = process.env.E2E_SERVER_ID;
  if (!serverId) {
    throw new Error("E2E_SERVER_ID is not set - expected from Playwright globalSetup.");
  }
  const testDaemon = buildSeededHost({
    serverId,
    endpoint: `127.0.0.1:${daemonPort}`,
    nowIso,
  });
  const createAgentPreferences = buildCreateAgentPreferences(testDaemon.serverId);

  await page.addInitScript(
    ({ daemon, preferences, seedNonce: nonce }) => {
      // `addInitScript` runs on every navigation (including reloads). Some tests intentionally
      // override storage and reload; they can opt out of seeding for the *next* navigation by
      // setting this flag before the reload.
      const disableOnceKey = "@solo:e2e-disable-default-seed-once";
      const disableValue = localStorage.getItem(disableOnceKey);
      if (disableValue) {
        localStorage.removeItem(disableOnceKey);
        if (disableValue === nonce) {
          return;
        }
      }

      localStorage.setItem("@solo:e2e", "1");
      localStorage.setItem("@solo:e2e-seed-nonce", nonce);

      // Hard-reset anything that could point to a developer's real daemon.
      localStorage.setItem("@solo:daemon-registry", JSON.stringify([daemon]));
      localStorage.removeItem("@solo:settings");
      localStorage.setItem("@solo:create-agent-preferences", JSON.stringify(preferences));
    },
    { daemon: testDaemon, preferences: createAgentPreferences, seedNonce },
  );
  return entries;
}

export { test, expect, type Page };
