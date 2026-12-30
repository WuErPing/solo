import { useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { FrameProps } from "./page-document";

export function PageFrame({ channel, commands, document, onEvent, scale, onFailure }: FrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const control = useRef<MessagePort | null>(null);
  useImperativeHandle(commands, () => action => {
    control.current?.postMessage({ type: "solo-zoom", action });
  }, []);
  useLayoutEffect(() => {
    function handle(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== "null" || event.data?.channel !== channel) return;
      if (event.data.type === "control") control.current ??= event.ports[0];
      else onEvent(event.data);
    }
    window.addEventListener("message", handle);
    return () => window.removeEventListener("message", handle);
  }, [channel, onEvent]);
  useLayoutEffect(() => () => {
    control.current?.close();
    control.current = null;
  }, [channel]);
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
