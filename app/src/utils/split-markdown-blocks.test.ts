import { expect, it } from "vitest";
import { splitMarkdownBlocks } from "./split-markdown-blocks";

it("keeps display math together even with paragraph breaks", () => {
  expect(splitMarkdownBlocks("Intro\n\n$$\nx\n\n+y\n$$\n\nEnd")).toEqual([
    "Intro", "$$\nx\n\n+y\n$$", "End",
  ]);
});

it("budgets adjacent display equations without breaking fenced examples", async () => {
  const { chunkMarkdownBlocks } = await import("./chunk-markdown-blocks");
  const lines = Array.from({ length: 1000 }, (_, i) => "$$ x_" + i + " $$");
  const chunks = chunkMarkdownBlocks(splitMarkdownBlocks(lines.join("\n")));
  expect(chunks).toHaveLength(250);
  const fence = ["```tex", ...lines, "```"].join("\n");
  expect(splitMarkdownBlocks(fence)).toEqual([fence]);
});
