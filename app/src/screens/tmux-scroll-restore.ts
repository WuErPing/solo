import type { PaneDraft } from "@/stores/tmux-recovery-store";

// A virtualized list reports only its measured extent. null means advance
// to the current edge and retry after the next batch of rows is measured.
export function restoreOffset(
  saved: NonNullable<PaneDraft["scroll"]>,
  end: number,
  inverted: boolean,
  reachedEnd: boolean,
): number | null {
  const legacy = inverted && !saved.fromEnd;
  if (!reachedEnd && (legacy || end < saved.offset)) return null;
  const offset = legacy ? end - saved.offset : saved.offset;
  return Math.min(end, Math.max(0, offset));
}

export interface ReadingAnchor {
  depth: number;
  height: number;
  offset: number;
}

// Web can deliver the scroll event for the previous end offset with the
// next batch's height before onContentSizeChange. Keep following the output
// unless the reader actually moved away from that offset.
export function shouldFollowGrowth(
  view: { following: boolean; contentHeight: number; offset: number },
  offset: number,
  contentHeight: number,
  inverted: boolean,
): boolean {
  return !inverted && view.following && view.contentHeight > 0 &&
    contentHeight > view.contentHeight && Math.abs(view.offset - offset) <= 2;
}

// While waiting for history, keep the user's most recent offset. Once rows
// arrive only accept events that echo our own (pixel-rounded) adjustment.
export function moveAnchor(
  anchor: ReadingAnchor | null,
  loading: boolean,
  previous: number,
  offset: number,
  following: boolean,
): ReadingAnchor | null {
  if (!anchor) return null;
  if (loading) return { ...anchor, offset };
  return following || Math.abs(offset - previous) > 2 ? null : anchor;
}
