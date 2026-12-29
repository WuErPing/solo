import type { RenderTask, RenderResult } from "./preview-render-queue";

export function workerDocument(bundle: string): string {
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-solo'; img-src data:">
<script nonce="solo">${bundle.replace(/<\/script/gi, "<\\/script")}
window.ReactNativeWebView.postMessage("ready");
</script>`;
}

export function workerRequest(id: number, task: RenderTask) {
  // Only this call and its JSON arguments cross the bridge, never user HTML.
  return `SoloRenderer.render(${id},${JSON.stringify(task).replace(/</g, "\\u003c")});true;`;
}

export function readWorkerReply(text: string): { id: number; result: RenderResult | null } | null {
  if (text.length > 4_200_000) return null;
  try {
    const { id, result } = JSON.parse(text);
    if (!Number.isSafeInteger(id)) return null;
    if (result === null) return { id, result };
    const { widthPx, heightPx, xml, pngDataUrl } = result;
    if (![widthPx, heightPx].every(n => Number.isFinite(n) && n > 0 && n <= 32768) ||
        !(xml?.startsWith("<svg ") || pngDataUrl?.startsWith("data:image/png;base64,"))) {
      return { id, result: null };
    }
    return { id, result };
  } catch {
    return null;
  }
}
