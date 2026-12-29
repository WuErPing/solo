import { expect, it, vi } from "vitest";
import { texToMathSvg } from "./math-svg";

// Keep the first lazy require of MathJax isolated from the Node rendering tests.
it("renders the first formula with React Native's navigator and no browser metadata", () => {
  const navigator = Object.freeze({ product: "ReactNative" });
  vi.stubGlobal("window", { navigator });
  try {
    const inline = texToMathSvg("x^2+y^2=z^2", false, 8.5);
    expect(inline?.xml).toContain("<path");
    const block = texToMathSvg(String.raw`\frac{a}{b}`, true, 9.8);
    expect(block?.xml).toContain('data-mml-node="mfrac"');
  } finally {
    vi.unstubAllGlobals();
  }
});
