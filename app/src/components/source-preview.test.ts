import { describe, expect, it, vi } from "vitest";
import { highlightCode } from "@getsolo/highlight";
import { highlightSmallSource, indexSourceBlocks } from "./source-preview";

vi.mock("@getsolo/highlight", () => ({ highlightCode: vi.fn() }));

describe("source preview limits", () => {
  it("keeps syntax colors on small files and skips the parser entirely on expensive inputs", () => {
    const tokens = [[{ text: "<body>", style: null }]];
    vi.mocked(highlightCode).mockReturnValue(tokens);
    expect(highlightSmallSource("<body>", "index.html")).toBe(tokens);
    for (const source of [
      '<div class="entry">Hello</div>\n'.repeat(2000),
      '<img src="data:image/png;base64,' + "a".repeat(8192) + '">',
      "\n".repeat(1000),
      ("x".repeat(600) + "\n").repeat(80),
    ]) {
      expect(highlightSmallSource(source, "index.html")).toBeNull();
    }
    expect(highlightCode).toHaveBeenCalledTimes(1);
  });

  it("bounds the number of styled spans even for dense markup in a small document", () => {
    vi.mocked(highlightCode).mockReturnValueOnce([Array(1800).fill({ text: "<", style: null })]);
    expect(highlightSmallSource("<i>".repeat(600), "page.htm")).toBeNull();
  });

  it("still shows source when the syntax parser fails", () => {
    vi.mocked(highlightCode).mockImplementationOnce(() => { throw new Error("parser failed"); });
    expect(highlightSmallSource("<bad>", "page.html")).toBeNull();
  });

  it.each([
    ["many short lines", "<body>\r\n" + "<b>中文</b>\n".repeat(15000) + "</body>\n"],
    ["a large single line", "x" + "🎉".repeat(150000) + "end"],
    ["blank lines", "\n".repeat(400)],
    ["long and short lines", "a\n" + "z".repeat(2045) + "\r\n🍀\nb\n" + "z".repeat(20000) + "\nend"],
  ])("indexes %s without losing text or breaking a Unicode pair", (_, source) => {
    const blocks = indexSourceBlocks(source);
    let line = 1;
    let cursor = 0;
    for (const block of blocks) {
      expect(block.start).toBe(cursor);
      expect(block.line).toBe(line);
      const text = source.slice(block.start, block.end);
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(2048);
      expect(text.split("\n").length).toBeLessThanOrEqual(17);
      expect(text).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(text.endsWith("\r") && source[block.end] === "\n").toBe(false);
      line += text.split("\n").length - 1;
      cursor = block.end;
    }
    expect(cursor).toBe(source.length);
  });
});
