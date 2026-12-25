import { test, expect } from "./fixtures";

test("Loop editor keeps its draft when switching between compact and desktop", async ({ page }) => {
  const server = process.env.E2E_SERVER_ID;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/h/${server}/loops/create`);
  const input = page.getByPlaceholder("e.g. Fix all test failures until CI passes");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill("Keep this prompt");
  const cwd = page.getByPlaceholder("e.g. /Users/me/project");
  const check = page.getByPlaceholder("e.g. go test ./...");
  await cwd.fill("/tmp/testing");
  await check.fill("go test ./...");
  for (const width of [768, 767, 1024, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(cwd).toHaveValue("/tmp/testing");
    await expect(check).toHaveValue("go test ./...");
    await expect(input).toHaveValue("Keep this prompt");
    await expect(page.getByText("The app encountered an error")).toHaveCount(0);
  }
});

for (const width of [767, 768]) {
  test(`Loop editor opens at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/h/${process.env.E2E_SERVER_ID}/loops/create`);
    await expect(page.getByPlaceholder("e.g. go test ./...")).toBeEditable();
  });
}
