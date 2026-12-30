import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { expect, test } from "./fixtures";
import { openFileExplorer, openFileFromExplorer } from "./helpers/file-explorer";
import { gotoWorkspace } from "./helpers/launcher";
import { createTempGitRepo } from "./helpers/workspace";
import { connectWorkspaceSetupClient } from "./helpers/workspace-setup";

test("isolates HTML, loads assets, reloads edits, and keeps large source bounded", async ({ page }) => {
  const html = `<!doctype html><link rel="stylesheet" href="./theme.css">
<h1 id="title">Report</h1><a href="./next.html">Next report</a>
<script>document.getElementById('title').textContent='Active report';console.log('preview-log')</script>
` + '<div class="row">Row</div>\n'.repeat(32000) + "Last line";
  const repo = await createTempGitRepo("solo-preview-", {
    files: [
      { path: "report.html", content: html },
      { path: "theme.css", content: "h1{color:rgb(10, 90, 120)}" },
      { path: "next.html", content: "<h1>Page two</h1>" },
    ],
  });
  const client = await connectWorkspaceSetupClient();
  const dev = createServer((request, response) => {
    if (request.url === "/app.js") {
      response.setHeader("Content-Type", "text/javascript");
      response.end("import {title} from './value.js';document.querySelector('h1').textContent=title");
    } else if (request.url === "/value.js") {
      response.end("export const title='Local module'");
    } else {
      response.setHeader("Content-Type", "text/html");
      response.end('<h1>Local server</h1><script type="module" src="/app.js"></script>');
    }
  });
  try {
    const { workspace } = await client.openProject(repo.path);
    if (!workspace) throw new Error("Cannot create fixture workspace");
    await gotoWorkspace(page, workspace.id);
    await openFileExplorer(page);
    await openFileFromExplorer(page, "report.html");
    const pane = page.getByTestId("html-preview");
    const frame = pane.frameLocator("iframe");
    const title = frame.locator("h1");
    await expect(title).toHaveText("Report", { timeout: 12000 });
    await expect(title).toHaveCSS("color", "rgb(10, 90, 120)");
    expect(await pane.locator("iframe").getAttribute("sandbox")).toBe("allow-scripts");
    // Paused snapshots must not reload from the host when changing windows.
    await pane.getByLabel("Auto refresh").click();
    await writeFile(path.join(repo.path, "report.html"), "<h1>Pending edit</h1>");
    await title.evaluate(() => window.scrollTo(0, 860));
    await expect.poll(() => title.evaluate(() => window.scrollY)).toBe(860);
    await pane.getByLabel("Full screen").click();
    await expect(title).toHaveText("Report");
    await expect.poll(() => title.evaluate(() => window.scrollY)).toBe(860);
    await pane.getByLabel("Exit full screen").click();
    await expect(title).toHaveText("Report");
    await writeFile(path.join(repo.path, "report.html"), html);
    await pane.getByLabel("Auto refresh").click();
    await title.evaluate(() => window.scrollTo(0, 0));
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(pane.getByLabel("Console")).toBeInViewport();
    await pane.getByLabel("Desktop viewport").click();
    await expect.poll(() => title.evaluate((element) => element.ownerDocument.documentElement.clientWidth))
      .toBeGreaterThan(900);
    await pane.getByLabel("Mobile viewport").click();
    await pane.getByLabel("Zoom in").click();
    await pane.getByLabel("Zoom out").click();
    await frame.getByText("Next report").click();
    await expect(title).toHaveText("Page two");
    await pane.getByLabel("Previous page").click();
    await expect(title).toHaveText("Report");
    await title.evaluate(() => window.scrollTo(0, 840));
    await expect.poll(() => title.evaluate(() => window.scrollY)).toBe(840);
    await writeFile(path.join(repo.path, "theme.css"), "h1{color:rgb(33, 44, 55)}");
    await expect(title).toHaveCSS("color", "rgb(33, 44, 55)", { timeout: 12000 });
    await expect.poll(() => title.evaluate(() => window.scrollY)).toBe(840);
    await pane.getByLabel("Reload preview").click();
    await expect(title).toHaveText("Report");
    await expect.poll(() => title.evaluate(() => window.scrollY)).toBe(840);
    await pane.getByLabel("Enable JavaScript").click();
    await pane.getByRole("button", { name: "Run scripts" }).click();
    await expect(title).toHaveText("Active report");
    await pane.getByLabel("Console").click();
    await expect(pane.getByTestId("preview-console")).toContainText("preview-log");
    await pane.getByLabel("Show source").click();
    await expect(pane.getByTestId("file-source-list")).toContainText("<h1");
    await expect(pane.getByTestId("file-source-list")).not.toContainText("Last line");
    await pane.getByLabel("Show preview").click();
    await expect(title).toHaveText("Active report");
    await frame.getByText("Next report").click();
    await expect(title).toHaveText("Page two");
    await expect(pane.getByLabel("Enable JavaScript")).toBeVisible();
    await pane.getByLabel("Previous page").click();
    await expect(title).toHaveText("Report");
    await page.setViewportSize({ width: 1400, height: 880 });
    await pane.getByLabel("Stop preview").click();
    await expect(pane.locator("iframe")).toHaveCount(0);

    await new Promise<void>((resolve) => dev.listen(0, "127.0.0.1", resolve));
    const addr = dev.address();
    if (!addr || typeof addr === "string") throw new Error("Missing development port");
    await page.getByTestId("workspace-header-menu-trigger").click();
    await page.getByTestId("workspace-header-preview").click();
    await page.getByLabel("Development port").fill(String(addr.port));
    await page.getByLabel("Open port").click();
    const local = page.frameLocator("iframe[title='HTML preview']").locator("h1");
    await expect(local).toHaveText("Local server");
    await page.getByLabel("Enable JavaScript").last().click();
    await page.getByRole("button", { name: "Run scripts" }).click();
    await expect(local).toHaveText("Local module");
    await page.getByLabel("Close browser").click();
  } finally {
    dev.close();
    await client.close();
    await repo.cleanup();
  }
});
