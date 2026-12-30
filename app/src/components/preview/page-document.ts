import type { Ref } from "react";
import type { Reading, ReaderCommand } from "./reading-state";
import { readerScript } from "./reader-script";

export interface PageEvent {
  channel: string;
  type: "ready" | "log" | "error" | "link" | "reading" | "matches" | "selection" | "style-failed" | "viewport" | "outline" | "hide" | "reveal";
  text: string;
}

export function parsePageEvent(value: unknown, channel: string): PageEvent | null {
  if (!value || typeof value !== "object") return null;
  const event = value as Partial<PageEvent>;
  if (event.channel !== channel || typeof event.text !== "string" || event.text.length > 2048) return null;
  switch (event.type) {
    case "ready":
    case "log":
    case "error":
    case "matches":
    case "selection":
    case "style-failed":
    case "viewport":
    case "outline":
    case "hide":
    case "reveal":
    case "reading":
    case "link":
      return event as PageEvent;
    default:
      return null;
  }
}

export function parsePortTarget(input: string) {
  const match = /^(?:(?:http:\/\/)?(?:localhost|127\.0\.0\.1):)?(\d{4,5})(\/(?!\/)[^\s#\\]*)?$/i.exec(input.trim());
  if (!match) return null;
  const port = Number(match[1]);
  if (port < 1024 || port > 65535 || port === 17612 || port === 6767) return null;
  return { port, path: match[2] ?? "/" };
}

// Runs in an opaque-origin sandbox, never in the app's own DOM. Even when
// page scripts are disabled, the nonce allows our small console/link observer.
export function buildPageDocument(html: string, scripts: boolean, channel: string, initial?: Reading) {
  const policy = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'",
    "img-src data: blob:", "font-src data:", "media-src data: blob:", "style-src 'unsafe-inline' data:",
    scripts ? "script-src 'unsafe-inline' data: blob:" : `script-src 'nonce-${channel}'`,
  ].join("; ");
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<script nonce="${channel}">
(() => {
  const send = (type, text = "") => parent.postMessage({channel:"${channel}", type, text:String(text).slice(0,2048)}, "*");
  let budget = 100;
  function log(type, message) {
    if (budget-- > 0) send(type, message);
    else if (budget === -1) send("log", "Console limit reached. Refresh to capture new messages.");
  }
  for (const key of ["log", "info", "warn", "error", "debug"]) {
    const original = console[key].bind(console);
    console[key] = (...items) => {
      original(...items);
      if (budget < 0) return;
      log(key === "error" ? "error" : "log", key + " · " + items.slice(0,10).map(item => {
        try { return typeof item === "object" ? JSON.stringify(item)?.slice(0,1024) : String(item).slice(0,1024); }
        catch { return "[object]"; }
      }).join(" "));
    };
  }
  addEventListener("error", e => log("error", e.message || ("Failed to load " + e.target?.tagName)), true);
  addEventListener("unhandledrejection", e => log("error", e.reason));
  addEventListener("click", e => {
    const a = e.target.closest?.("a");
    if (!a) return;
    const path = a.getAttribute("data-solo-path");
    if (!path && a.getAttribute("href")?.startsWith("#")) return;
    e.preventDefault();
    if (path && e.isTrusted) send("link", path);
    else log("log","External navigation blocked");
  }, true);
  const controls = new MessageChannel();
  parent.postMessage({channel:"${channel}",type:"control",text:""}, "*", [controls.port2]);
  ${readerScript(initial)}
  addEventListener("DOMContentLoaded", () => send("ready"), {once:true});
})();
</script>` + html;
}

export interface FrameProps {
  channel: string;
  commands: Ref<(action: ReaderCommand) => void>;
  document: string;
  onEvent: (event: unknown) => void;
  onFailure: () => void;
  scale: number;
}
