import { useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { FrameProps } from "./page-document";

export function PageFrame({ commands, document, onEvent, scale, onFailure }: FrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  useImperativeHandle(commands, () => action => {
    frame.current?.contentWindow?.postMessage({ type: "solo-zoom", action }, "*");
  }, []);
  useLayoutEffect(() => {
    function handle(event: MessageEvent) {
      if (event.source === frame.current?.contentWindow && event.origin === "null") onEvent(event.data);
    }
    window.addEventListener("message", handle);
    return () => window.removeEventListener("message", handle);
  }, [onEvent]);
  return (
    <iframe
      ref={frame}
      title="HTML preview"
      referrerPolicy="no-referrer"
      sandbox="allow-scripts"
      srcDoc={document}
      onError={onFailure}
      style={{
        border: 0, backgroundColor: "#fff", transformOrigin: "top left", flexShrink: 0,
        width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})`,
      }}
    />
  );
}
