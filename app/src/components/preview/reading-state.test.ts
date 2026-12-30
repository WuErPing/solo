import { expect, it } from "vitest";
import { parseReading, ReadingHistory } from "./reading-state";

const position = { x: 100, y: 300, zoom: 1.5, nested: [[[0, 1], 210, 0]] };

it("accepts bounded numeric reading positions without retaining document content", () => {
  expect(parseReading(JSON.stringify({ ...position, html: "private" }))).toEqual(position);
  expect(parseReading(JSON.stringify({ ...position, zoom: "fit" }))?.zoom).toBe("fit");
  for (const bad of [null, {}, { ...position, x: "-1" }, { ...position, zoom: 20 },
    { ...position, nested: [[[1,"test"], 2, 0]] }, { ...position, nested: Array(30).fill([[1], 1, 1]) }]) {
    expect(parseReading(JSON.stringify(bad))).toBeNull();
  }
});

it("restores per document, evicts least recently visited documents, and keeps zoom", () => {
  const history = new ReadingHistory(2);
  history.save("one", parseReading(JSON.stringify(position))!);
  history.save("two", { ...position, nested: [], zoom: "fit" });
  expect(history.read("one")).toEqual(position);
  history.save("three", { ...position, nested: [] });
  expect(history.read("two")).toBeUndefined();
  expect(history.read("one")?.zoom).toBe(1.5);
});
