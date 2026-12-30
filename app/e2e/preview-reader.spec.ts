import { expect, test, type Page } from "@playwright/test";
import { buildPageDocument } from "../src/components/preview/page-document";
import { parseReading, type Reading, type ZoomAction } from "../src/components/preview/reading-state";

const html = `<style>body{margin:0}section{overflow:auto;width:280px}div{height:180px;width:1440px}</style>
<section><div>wide table</div></section><div style="height:2000px">page</div><button>Action</button>`;

async function openReader(page: Page, initial?: Reading) {
  await page.setContent('<iframe sandbox="allow-scripts" width="360" height="600"></iframe>');
  await page.evaluate((srcdoc) => {
    window.onmessage = e => {
      if (e.data.type === "reading") document.title = e.data.text;
    };
    document.querySelector("iframe")!.srcdoc = srcdoc;
  }, buildPageDocument(html, false, "reader", initial));
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("section")).toBeVisible();
  return frame.locator("body");
}

async function zoom(page: Page, action: ZoomAction) {
  await page.evaluate(action => document.querySelector("iframe")!.contentWindow!.postMessage(
    { type: "solo-zoom", action }, "*"), action);
}

test("fits the entire width, resets to 1:1 and restores scroll and nested offsets on remount", async ({ page }) => {
  const body = await openReader(page);
  const width = () => body.evaluate(b => b.ownerDocument.documentElement.scrollWidth);
  await expect.poll(width).toBe(1440);
  await zoom(page, "fit");
  await expect.poll(width).toBe(360);
  await zoom(page, "actual");
  await expect.poll(width).toBe(1440);
  expect(await body.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
  await zoom(page, "in");
  await expect.poll(width).toBe(1800);
  await body.evaluate(b => {
    b.querySelector("section")!.scrollLeft = 305;
    b.ownerDocument.defaultView!.scrollTo(200, 462);
  });
  const saved = async () => parseReading(await page.title());
  await expect.poll(saved).toMatchObject({ x: 200, y: 462, zoom: 1.25, nested: [[expect.any(Array), expect.closeTo(305, 0), 0]] });
  const next = await openReader(page, (await saved())!);
  await expect.poll(() => next.evaluate(b => [
    b.ownerDocument.documentElement.scrollWidth, window.scrollX, window.scrollY, b.querySelector("section")!.scrollLeft,
  ])).toEqual([1800, 200, 462, expect.closeTo(305, 0)]);
  await zoom(page, "fit");
  await expect.poll(width).toBe(360);
  await zoom(page, "actual");
  await expect.poll(width).toBe(1440);
  const tableOffset = await next.evaluate(b => b.querySelector("section")!.scrollLeft);
  expect(tableOffset).toBeCloseTo(305, -1);
});

test("zooms around the double tap, ignores interactive controls and supports pinch", async ({ page }) => {
  const body = await openReader(page);
  const scale = () => body.evaluate(b => b.querySelector("div")!.getBoundingClientRect().width / 1440);
  const tap = () => body.evaluate(b => b.dispatchEvent(new MouseEvent("dblclick", { clientX: 100, clientY: 80, bubbles: true })));
  await tap();
  await expect.poll(scale).toBe(2);
  await expect.poll(() => body.evaluate(() => [window.scrollX, window.scrollY])).toEqual([100, 80]);
  await tap();
  await expect.poll(scale).toBe(1);
  await body.evaluate(b => b.querySelector("button")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(await scale()).toBe(1);
  await body.evaluate(b => {
    for (const [type, xs] of [["touchstart", [90, 190]], ["touchmove", [40, 240]], ["touchend", []]] as const) {
      const touches = xs.map((clientX, identifier) => new Touch({ identifier, target: b, clientX, clientY: 120 }));
      b.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
    }
  });
  await expect.poll(scale).toBe(2);
});

test("zoom out never enlarges a fitted ultrawide page", async ({ page }) => {
  const body = await openReader(page);
  await body.evaluate(b => { b.querySelector("div:last-of-type")!.setAttribute("style", "width:7200px"); });
  await zoom(page, "fit");
  const width = () => body.evaluate(b => b.ownerDocument.documentElement.scrollWidth);
  await expect.poll(width).toBe(360);
  await zoom(page, "out");
  await body.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await width()).toBe(360);
});
