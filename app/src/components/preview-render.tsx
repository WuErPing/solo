import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { PreviewQueue, type RenderResult, type RenderTask } from "./preview-render-queue";
import { isWeb } from "@/constants/platform";
import { Buffer } from "buffer";

class DocumentRenderer {
  queue = new PreviewQueue();
  pump?: () => void;
  constructor(private mount: () => void) {}

  subscribe(task: RenderTask, receive: (value: RenderResult | null) => void) {
    const cancel = this.queue.subscribe(task, receive);
    if (this.pump) this.pump();
    else this.mount();
    return cancel;
  }
}

const Context = createContext<DocumentRenderer | null>(null);

export function PreviewRenderProvider({ children }: React.PropsWithChildren) {
  const [started, start] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [renderer] = useState(() => new DocumentRenderer(() => start(true)));
  // Avoid importing native WebView and its payload for plain text documents.
  const Host = started
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ? (require("./preview-render-host") as typeof import("./preview-render-host")).PreviewRenderHost
    : null;
  return (
    <Context.Provider value={renderer}>
      {children}
      {Host ? <Host key={epoch} renderer={renderer} onLost={restart => {
        if (restart) setEpoch(value => value + 1);
        else start(false);
      }} /> : null}
    </Context.Provider>
  );
}

export type { DocumentRenderer };

export function useRenderedFigure(task: RenderTask | null) {
  const renderer = useContext(Context);
  const [last, setLast] = useState<{ task: RenderTask; value: RenderResult | null }>();
  const hit = useMemo<RenderResult | undefined>(() => {
    if (!task) return;
    if (isWeb && task.kind === "raster") {
      // A browser image has its own inert SVG document. Never inline its markup.
      return {
        widthPx: task.svg.widthPx, heightPx: task.svg.heightPx,
        pngDataUrl: "data:image/svg+xml;base64," + Buffer.from(task.svg.xml).toString("base64"),
      };
    }
    return renderer?.queue.cached(task);
  }, [renderer, task]);
  useEffect(() => {
    if (task && renderer && !hit) {
      return renderer.subscribe(task, value => setLast({ task, value }));
    }
  }, [renderer, task, hit]);
  if (hit) return hit;
  if (!renderer || !task) return null;
  return last?.task === task ? last.value : undefined;
}
