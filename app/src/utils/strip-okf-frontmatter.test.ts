import { describe, expect, it } from "vitest";
import { stripOkfFrontmatter } from "./strip-okf-frontmatter";

describe("stripOkfFrontmatter", () => {
  it("removes just the first block, including multiline metadata", () => {
    const header = "---\ndescription: |\n  First line\n\n  Last line\ntype: Metric\n---\n";
    const body = "# Revenue\n\n---\n\n~~~yaml\n---\ntype: Example\n---\n~~~";
    expect(stripOkfFrontmatter(header + body)).toBe(body);
  });

  it("handles bundle metadata, a BOM and Windows line endings", () => {
    const source = '\uFEFF---\r\nokf_version: "0.3"\r\n---\r\n# Index\r\n';
    expect(stripOkfFrontmatter(source)).toBe("# Index\r\n");
  });

  it("accepts a closing delimiter at the end of the file", () => {
    expect(stripOkfFrontmatter("---\ntype: Table\n---")).toBe("");
  });

  it.each([
    "---\nAn ordinary paragraph\n---\n# Heading",
    "---\ntitle: Other frontmatter\nchild:\n  type: Nested\n---\nBody",
    '---\ntype: ""\n---\nBody',
    "---\ntype: Table\ntags: [invalid\n---\nBody",
    "---\ntype: Table\n# No closing delimiter",
    "# Intro\n\n---\ntype: Table\n---\nBody",
  ])("preserves Markdown without a valid leading OKF header: %j", (source) => {
    expect(stripOkfFrontmatter(source)).toBe(source);
  });
});
