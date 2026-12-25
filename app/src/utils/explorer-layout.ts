import {
  MAX_EXPLORER_SIDEBAR_WIDTH,
  MIN_EXPLORER_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
} from "@/stores/panel-store";

const MIN_CONTENT_WIDTH = 520;

// Clamp only the rendered width. User preferences survive zoom and resizing.
export function explorerLayout(viewport: number, left: number, preferred: number) {
  const content =
    viewport - Math.min(left, Math.max(MIN_SIDEBAR_WIDTH, viewport - MIN_CONTENT_WIDTH));
  const overlay = content - MIN_CONTENT_WIDTH < MIN_EXPLORER_SIDEBAR_WIDTH;
  const maxWidth = Math.max(
    MIN_EXPLORER_SIDEBAR_WIDTH,
    Math.min(MAX_EXPLORER_SIDEBAR_WIDTH, content - (overlay ? 48 : MIN_CONTENT_WIDTH)),
  );
  return { overlay, maxWidth, width: Math.min(preferred, maxWidth) };
}
