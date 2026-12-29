import { boundedScale } from "./preview-geometry";
// Runs in an offline WebView. Never insert document markup into its DOM.
import { texToMathSvg } from "./math-svg";
import type { RenderTask, RenderResult } from "./preview-render-queue";
import type { SvgDocument } from "./svg-document";

async function rasterize({ xml, widthPx, heightPx }: SvgDocument): Promise<RenderResult | null> {
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
    xml.replace(/<svg\b[^>]*>/i, root => {
      const attrs = root.slice(4).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
      return '<svg width="' + widthPx + '" height="' + heightPx + '"' + attrs;
    }),
  );
  await image.decode();
  const canvas = document.createElement("canvas");
  const scale = boundedScale(widthPx, heightPx, 1, 3);
  canvas.width = Math.max(1, Math.round(scale * widthPx));
  canvas.height = Math.max(1, Math.round(scale * heightPx));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pngDataUrl = canvas.toDataURL("image/png");
  if (pngDataUrl.length > 4_000_000 || !pngDataUrl.startsWith("data:image/png;base64,")) return null;
  return { widthPx, heightPx, pngDataUrl };
}

export async function render(id: number, task: RenderTask) {
  let result: RenderResult | null = null;
  try {
    result = task.kind === "math"
      ? texToMathSvg(task.tex, task.display)
      : await rasterize(task.svg);
  } catch {
    // Bad input degrades independently. Do not echo private document text to logs.
  }
  const bridge = (window as Window & { ReactNativeWebView?: { postMessage: (text: string) => void } }).ReactNativeWebView;
  bridge?.postMessage(JSON.stringify({ id, result }));
}
