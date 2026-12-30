import { expect, it } from "vitest";
import { cssPatch, SnapshotCache, retryDelay } from "./reader-policy";
import { parseOutline, ReadingHistory } from "./reading-state";

it("accepts only small, normalized numeric page outlines", () => {
  expect(parseOutline("[[0,0,500,250]]")).toEqual([[0,0,.5,.25]]);
  expect(parseOutline("[[0,-1,400,300]]")).toEqual([]);
  expect(parseOutline(JSON.stringify(Array(33).fill([0,0,1000,1000])))).toEqual([]);
});

it("patches only stylesheet text, falls back for changes to structure or scripts", () => {
  const page = "<style>body{color:red}</style><h1>Hello</h1>";
  expect(cssPatch(page, page.replace("red", "blue"))).toEqual(["body{color:blue}"]);
  expect(cssPatch(page, page.replace("Hello", "Goodbye"))).toBeNull();
  expect(cssPatch(page, page.replace("style>", "style media=print>"))).toBeNull();
  expect(cssPatch(page, page + "<script>foo()</script>")).toBeNull();
});

it("bounds renderer restarts and offline snapshots", () => {
  expect([0, 1, 2].map(retryDelay)).toEqual([400, 1200, null]);
  const cache = new SnapshotCache(10);
  const page = { html: "abc", revision: "a" };
  cache.save("first", page);
  cache.save("second", page);
  expect(cache.read("first")).toBeUndefined();
  expect(cache.read("second")).toEqual(page);
  cache.save("second", { ...page, html: "x".repeat(40) });
  expect(cache.read("second")).toBeUndefined();
});

it("rehydrates bounded readings, sanitizes old storage and preserves fresh interactions", () => {
  const cache = new ReadingHistory(2);
  const entry = {x:5, y:200, zoom:1.5, nested:[]};
  cache.save("a", entry);
  const restored = new ReadingHistory(2);
  restored.restore(cache.serialize());
  expect(restored.read("a")).toEqual(entry);
  restored.restore(JSON.stringify([["a", {...entry,y:0}],["b", {x:"abc"}]]));
  expect(restored.read("a")).toEqual(entry);
  expect(restored.read("b")).toBeUndefined();
  expect(() => restored.restore("{")).not.toThrow();
});
