// Bundled only into the offline preview renderer. Keep this module free of
// React Native imports so MathJax never runs in the UI runtime.
/* eslint-disable @typescript-eslint/no-require-imports -- initialize only on the first TeX job */
export interface MathSvgData {
  /** Complete `<svg …>…</svg>` document ready for `SvgXml`. */
  xml: string;
  widthPx: number;
  heightPx: number;
  /** Distance from the box top to the TeX baseline, in px. */
  baselinePx: number;
  /** Downward shift (px) that aligns the box with the host text baseline. */
  baselineShiftPx: number;
}

interface MathJaxLite {
  convert(tex: string, options: { display: boolean }): unknown;
  outerHTML(node: unknown): string;
}

let mathjaxDoc: MathJaxLite | null | undefined;

function getMathJaxDoc(): MathJaxLite | null {
  if (mathjaxDoc !== undefined) {
    return mathjaxDoc;
  }
  try {
    const { mathjax } = require("@mathjax/src/js/mathjax.js");
    const { TeX } = require("@mathjax/src/js/input/tex.js");
    const { SVG } = require("@mathjax/src/js/output/svg.js");
    const { liteAdaptor } = require("@mathjax/src/js/adaptors/liteAdaptor.js");
    const { RegisterHTMLHandler } = require("@mathjax/src/js/handlers/html.js");
    require("@mathjax/src/js/input/tex/ams/AmsConfiguration.js");
    // The classic TeX font includes its glyphs locally, so conversion stays synchronous.
    const { MathJaxTexFont } = require("@mathjax/mathjax-tex-font/js/svg.js");
    const adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    const doc = mathjax.document("", {
      InputJax: new TeX({ packages: ["base", "ams"] }),
      // fontCache 'none' inlines every glyph path — slower per render, but the
      // results are cached below and SvgXml needs no external <defs>.
      OutputJax: new SVG({
        fontCache: "none",
        fontData: MathJaxTexFont,
        // The native renderer measures a single SVG for the entire expression.
        linebreaks: { inline: false },
      }),
    });
    mathjaxDoc = {
      convert: (tex, options) => doc.convert(tex, options),
      outerHTML: (node) => adaptor.outerHTML(node),
    };
  } catch {
    mathjaxDoc = null;
  }
  return mathjaxDoc;
}

const SVG_NS = 'xmlns="http://www.w3.org/2000/svg"';
function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}="([^"]*)"`));
  return match ? match[1] : null;
}

function parseSvgDocument(outer: string, pxPerEx: number): MathSvgData | null {
  const start = outer.indexOf("<svg");
  if (start < 0) return null;
  // MathJax does not throw on malformed TeX — it renders an <merror> box
  // instead. Treat that as failure so the caller can degrade to raw TeX text.
  if (outer.includes("data-mjx-error")) return null;
  const tagEnd = outer.indexOf(">", start);
  const close = outer.lastIndexOf("</svg>");
  if (tagEnd < 0 || close < 0 || close <= tagEnd) return null;

  const svgTag = outer.slice(start, tagEnd + 1);
  const widthEx = Number(attr(svgTag, "width")?.replace(/ex$/, ""));
  const heightEx = Number(attr(svgTag, "height")?.replace(/ex$/, ""));
  const viewBox = (attr(svgTag, "viewBox") ?? "").trim().split(/\s+/).map(Number);
  if (!Number.isFinite(widthEx) || !Number.isFinite(heightEx) || viewBox.length !== 4) {
    return null;
  }
  const [vbX, vbY, vbW, vbH] = viewBox;
  if (viewBox.some((n) => !Number.isFinite(n)) || vbW <= 0 || vbH <= 0 || heightEx <= 0) {
    return null;
  }

  const widthPx = Math.max(1, Math.round(widthEx * pxPerEx));
  const heightPx = Math.max(1, Math.round(heightEx * pxPerEx));
  const baselinePx = ((-vbY) / vbH) * heightPx;
  // MathJax declares how the box aligns with the surrounding text baseline
  // (e.g. vertical-align: -0.464ex). A negative value means "shift down"; the
  // attachment layout in RN leaves the box too high by exactly this amount.
  const verticalAlign = svgTag.match(/vertical-align:\s*(-?[\d.]+)ex/);
  const baselineShiftPx = verticalAlign ? -Number(verticalAlign[1]) * pxPerEx : 0;
  // currentColor is resolved at paint time. Geometry survives theme changes.
  const inner = outer.slice(tagEnd + 1, close);

  return {
    xml: `<svg ${SVG_NS} viewBox="${vbX} ${vbY} ${vbW} ${vbH}">${inner}</svg>`,
    widthPx,
    heightPx,
    baselinePx,
    baselineShiftPx,
  };
}

export function texToMathSvg(
  tex: string,
  display: boolean,
  pxPerEx = display ? 9.8 : 8.5,
): MathSvgData | null {
  if (tex.length > 8192) return null;
  const doc = getMathJaxDoc();
  if (!doc) return null;
  try {
    const outer = doc.outerHTML(doc.convert(tex, { display }));
    if (outer.length > 512 * 1024 || (outer.match(/<path\b/g)?.length ?? 0) > 400) return null;
    return parseSvgDocument(outer, pxPerEx);
  } catch {
    return null;
  }
}
