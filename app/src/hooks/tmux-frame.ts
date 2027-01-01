import type { DaemonClient } from "@server/client/daemon-client";
import type { PaneTarget } from "@/stores/tmux-recovery-store";

type Reply = Awaited<ReturnType<DaemonClient["tmuxCapturePane"]>>;
type Base = { content: string; contentHash?: string };

export function applyPaneDelta(previous: Base | undefined, delta: NonNullable<Reply["delta"]>) {
  if (!previous || previous.contentHash !== delta.base) return null;
  const lines = previous.content.split("\n");
  const { drop, keep, tail, rows } = delta;
  if (drop + keep + tail > lines.length) return null;
  return [...lines.slice(drop, drop + keep), ...rows, ...lines.slice(lines.length - tail)].join("\n");
}

export async function captureTarget(
  client: DaemonClient, target: PaneTarget, depth: number, previous?: Base, signal?: AbortSignal,
): Promise<Reply> {
  const read = (hash?: string) =>
    client.terminal.tmuxCapturePane(target.paneId, -depth, hash, undefined, undefined, target);
  let frame = await read(previous?.contentHash);
  if (frame.delta && !frame.error) {
    const content = applyPaneDelta(previous, frame.delta);
    if (content !== null) frame = { ...frame, content };
    else {
      if (signal?.aborted) throw new Error("Pane capture cancelled");
      frame = await read();
      if (frame.delta || frame.changed === false) throw new Error("Missing full pane capture");
    }
  }
  if (frame.error) throw new Error(frame.error);
  const { pane, cursor } = frame;
  if (!pane || pane.paneId !== target.paneId || pane.panePid !== target.panePid ||
      pane.sessionName !== target.sessionName || cursor?.panePid !== target.panePid) {
    throw new Error("Pane changed or closed. Choose a pane to continue.");
  }
  return frame;
}

export function paneSnapshot(frame: Reply) {
  const colors = frame as Reply & { defaultFg?: string | null; defaultBg?: string | null };
  return {
    content: frame.content ?? "",
    contentHash: frame.error ? undefined : frame.contentHash ?? undefined,
    error: frame.error ?? null,
    defaultFg: colors.defaultFg ?? null,
    defaultBg: colors.defaultBg ?? null,
    paneCols: frame.paneCols ?? null,
    cursor: frame.cursor,
    piPaging: frame.piPaging === true,
  };
}
