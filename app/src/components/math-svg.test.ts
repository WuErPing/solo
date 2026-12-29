/**
 * @vitest-environment node
 *
 * The native math renderer: MathJax tex-svg → react-native-svg. Size is
 * derived synchronously from the TeX source (no async measuring), so these
 * tests pin the geometry contract the components rely on.
 */
import { describe, expect, it } from "vitest";
import { fitScale } from "./preview-geometry";
import { texToMathSvg } from "./math-svg";

const EX = 8.5;

describe("texToMathSvg", () => {
  it("renders inline math with positive bounds and a baseline inside the box", () => {
    const data = texToMathSvg("y_{true}", false, EX);
    expect(data).not.toBeNull();
    expect(data!.widthPx).toBeGreaterThan(0);
    expect(data!.heightPx).toBeGreaterThan(0);
    expect(data!.baselinePx).toBeGreaterThan(0);
    expect(data!.baselinePx).toBeLessThanOrEqual(data!.heightPx);
    expect(data!.xml.startsWith("<svg")).toBe(true);
    expect(data!.xml).toContain("<path");
  });

  it("renders display math and keeps the theme color deferred", () => {
    const data = texToMathSvg("\\frac{a}{b} + \\int_{0}^{\\infty} x^2 \\, dx", true, EX);
    expect(data).not.toBeNull();
    expect(data!.xml).toContain("currentColor");
  });

  it("keeps a complete inline expression in one SVG with no external glyph references", () => {
    const formula = texToMathSvg(String.raw`a + b = \sum_{i=1}^n i + \mathbb{R}`, false, EX);
    expect(formula?.xml.match(/<svg\b/g)).toHaveLength(1);
    expect(formula?.xml).not.toContain("<use");
    expect(formula!.widthPx).toBeGreaterThan(texToMathSvg("a + b", false, EX)!.widthPx);
  });

  it("renders AMS matrices synchronously", () => {
    const matrix = texToMathSvg(String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`, true, EX);
    expect(matrix?.xml).toContain('data-mml-node="mtable"');
  });

  it("returns null for un-typesettable TeX", () => {
    expect(texToMathSvg("\\frac{", false, EX)).toBeNull();
    expect(texToMathSvg("\\notarealcommand{", false, EX)).toBeNull();
  });

  it("scales dimensions with pxPerEx", () => {
    const small = texToMathSvg("x^2", false, 8.5);
    const large = texToMathSvg("x^2", false, 17);
    expect(large!.widthPx).toBeGreaterThan(small!.widthPx);
    expect(large!.heightPx).toBeGreaterThan(small!.heightPx);
  });

  it("reports a downward baseline shift for inline math (MathJax vertical-align)", () => {
    const data = texToMathSvg("y_{true}", false, EX);
    expect(data).not.toBeNull();
    // vertical-align is negative for inline math, i.e. shift down.
    expect(data!.baselineShiftPx).toBeGreaterThan(0);
  });

  it("rejects excessive TeX before typesetting", () => {
    expect(texToMathSvg("x".repeat(8193), false)).toBeNull();
  });

  it("fitScale shrinks only overflowing formulas", () => {
    expect(fitScale(100, 0)).toBe(1);
    expect(fitScale(100, 300)).toBe(1);
    expect(fitScale(600, 300)).toBeCloseTo(0.5);
  });
});
