import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { workerDocument, workerRequest, readWorkerReply } from "../src/components/preview-worker-protocol";

const { buildPreviewWorker } = createRequire(__filename)("../scripts/preview-worker.cjs");

// Run separately from unit tests: the CI unit runner has no Chromium installation.
test("converts formulas and complex SVG offline in the actual renderer", async ({ page }) => {
  const messages: string[] = [];
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));
  await page.exposeFunction("receive", (value: string) => messages.push(value));
  await page.evaluate("window.ReactNativeWebView = { postMessage: window.receive }");
  await page.setContent(workerDocument(buildPreviewWorker()));
  await expect.poll(() => messages[0]).toBe("ready");
  const xml = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200"><script>alert(1)</script>' +
    '<image href="https://example.invalid/leak"/>' + '<rect width="10" height="10"/>'.repeat(3000) + '</svg>';
  await page.evaluate(workerRequest(1, { kind: "math", display: false, tex: "\\frac{" }));
  await page.evaluate(workerRequest(2, { kind: "math", display: true, tex: "\\frac{x}{y}" }));
  await page.evaluate(workerRequest(3, { kind: "raster", svg: { xml, widthPx: 400, heightPx: 200 } }));
  await expect.poll(() => messages.length).toBe(4);
  const results = messages.slice(1).map(readWorkerReply);
  expect(results[0]?.result).toBeNull();
  expect(results[1]?.result?.xml).toContain("<path");
  expect(results[2]?.result?.pngDataUrl).toMatch(/^data:image\/png;base64,/);
  expect(requests).toEqual([]);
});
