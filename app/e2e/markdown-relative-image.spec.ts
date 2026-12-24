// Markdown previews resolve relative image references (e.g. `imgs/foo.svg`)
// against the document's own directory and fetch them from the daemon. Without
// that, the markdown renderer prefixes its `https://` default handler and
// requests a bogus URL, so imported diagrams never appear.
import { expect, test } from "./fixtures";
import {
  expectFileTabOpen,
  expandFolder,
  openFileExplorer,
  openFileFromExplorer,
} from "./helpers/file-explorer";
import { gotoWorkspace } from "./helpers/launcher";
import { createTempGitRepo } from "./helpers/workspace";
import {
  connectWorkspaceSetupClient,
  type WorkspaceSetupDaemonClient,
} from "./helpers/workspace-setup";

const SVG_LABEL = "relative-svg-ok";
const SVG_SOURCE = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 100" font-family="sans-serif">',
  '<rect width="240" height="100" fill="#ffffff"/>',
  `<text x="12" y="40" font-size="16" fill="#111827">${SVG_LABEL}</text>`,
  "</svg>",
].join("");

let tempRepo: { path: string; cleanup: () => Promise<void> };
let workspaceId: string;
let seedClient: WorkspaceSetupDaemonClient;

test.beforeAll(async () => {
  tempRepo = await createTempGitRepo("markdown-image-", {
    files: [
      {
        path: "docs/guide.md",
        content: [
          "---",
          "type: Guide",
          "title: Hidden metadata",
          "---",
          "# Guide",
          "",
          "| 名称 | [参考资料](https://example.org/docs) |",
          "| --- | --- |",
          "| 入门 | 参见 [使用说明](./指南.md) 和 [**官网**](https://example.org) |",
          "| 其他 | [外部路径](../../outside.md) |",
          "",
          `![Architecture](imgs/architecture.svg)`,
          "",
          "![Missing Diagram](imgs/does-not-exist.svg)",
          "",
          "~~~yaml",
          "type: Visible sample",
          "~~~",
        ].join("\n"),
      },
      { path: "docs/指南.md", content: "# 本地文档" },
      { path: "docs/imgs/architecture.svg", content: SVG_SOURCE },
    ],
  });
  seedClient = await connectWorkspaceSetupClient();
  const result = await seedClient.openProject(tempRepo.path);
  if (!result.workspace) {
    throw new Error(result.error ?? "Failed to seed workspace");
  }
  workspaceId = String(result.workspace.id);
});

test.afterAll(async () => {
  await seedClient?.close();
  await tempRepo?.cleanup();
});

async function openGuide(page: Parameters<typeof gotoWorkspace>[0]): Promise<void> {
  await gotoWorkspace(page, workspaceId);
  await openFileExplorer(page);
  await expandFolder(page, "docs");
  await openFileFromExplorer(page, "guide.md");
  await expectFileTabOpen(page, "docs/guide.md");
}

test("hides OKF metadata and preserves YAML examples in the Markdown body", async ({ page }) => {
  await openGuide(page);

  const pane = page.getByTestId("workspace-file-pane");
  await expect(pane).toContainText("Guide");
  await expect(pane).toContainText("Visible sample");
  await expect(pane).not.toContainText("Hidden metadata");
});

test("renders links in table headers and cells and opens relative files in the workspace", async ({ page }) => {
  await openGuide(page);
  const pane = page.getByTestId("workspace-file-pane");
  await expect(pane).toContainText("参见 使用说明 和 官网");
  await expect(pane.getByText("外部路径", { exact: true })).toHaveCSS("text-decoration-line", "none");
  await expect(pane.getByRole("link", { name: "参考资料" })).toHaveAttribute(
    "href",
    "https://example.org/docs",
  );
  await expect(pane.getByRole("link", { name: "官网" })).toHaveAttribute(
    "href",
    "https://example.org",
  );
  await expect(pane.getByText("使用说明", { exact: true })).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  await pane.getByRole("link", { name: "使用说明" }).click();
  await expectFileTabOpen(page, "docs/指南.md");
  await expect(page.getByText("本地文档", { exact: true })).toBeVisible();
});

test.describe("Markdown relative images", () => {
  test("renders an imported SVG and opens the fullscreen viewer", async ({ page }) => {
    await openGuide(page);

    const figure = page.getByTestId("markdown-file-image-svg").first();
    await expect(figure).toBeVisible({ timeout: 30_000 });
    await expect(figure.locator("svg").first()).toBeVisible();
    await expect(figure).toContainText(SVG_LABEL);

    await figure.getByRole("button", { name: "Expand Architecture" }).click();
    const close = page.getByTestId("diagram-lightbox-close");
    await expect(close).toBeVisible();
    await close.click();
    await expect(close).toHaveCount(0);
  });

  test("falls back to the alt text when the referenced file is missing", async ({ page }) => {
    await openGuide(page);

    const missing = page.getByTestId("markdown-file-image-missing").first();
    await expect(missing).toBeVisible({ timeout: 30_000 });
    await expect(missing).toContainText("Missing Diagram");
  });
});
