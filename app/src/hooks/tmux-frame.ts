import type { DaemonClient } from "@server/client/daemon-client";
import type { PaneTarget } from "@/stores/tmux-recovery-store";

export class PaneVerificationError extends Error {
  constructor() {
    super("Pane changed or closed. Choose a pane to continue.");
  }
}

type Reply = Awaited<ReturnType<DaemonClient["tmuxCapturePane"]>>;
export type PaneDelta = NonNullable<Reply["delta"]>;
type Base = { content: string; contentHash?: string };

export function applyPaneDelta(previous: Base | undefined, delta: NonNullable<Reply["delta"]>) {
  if (!previous || previous.contentHash !== delta.base) return null;
  const lines = previous.content.split("\n");
  const { drop, keep, tail, rows } = delta;
  if (drop + keep + tail > lines.length) return null;
  return [...lines.slice(drop, drop + keep), ...rows, ...lines.slice(lines.length - tail)].join("\n");
}

function streamTarget(client: DaemonClient, target: PaneTarget) {
  return client.getLastServerInfoMessage?.()?.capabilities?.tmuxStream ? { ...target, stream: true } : target;
}

export async function captureTarget(
  client: DaemonClient, target: PaneTarget, depth: number, previous?: Base, signal?: AbortSignal,
): Promise<Reply> {
  const params = streamTarget(client, target);
  const read = (hash?: string) =>
    client.terminal.tmuxCapturePane(target.paneId, -depth, hash, undefined, undefined, params);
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
  if (frame.error?.startsWith("Pane changed")) throw new PaneVerificationError();
  if (frame.error) throw new Error(frame.error);
  const { pane, cursor } = frame;
  if (!pane || pane.paneId !== target.paneId || pane.panePid !== target.panePid ||
      pane.sessionName !== target.sessionName || cursor?.panePid !== target.panePid) {
    throw new PaneVerificationError();
  }
  return frame.changed === false && previous ? { ...frame, content: previous.content } : frame;
}

// A dashboard selection creates a fresh target object. Start the guarded
// read at tap time and hand it to that exact mount, never to a later visit.
const openings = new WeakMap<PaneTarget, {
  client: DaemonClient; depth: number; at: number; frame: Promise<Reply>;
}>();

export function beginPaneOpen(client: DaemonClient | null, target: PaneTarget, depth: number) {
  if (!client?.getLastServerInfoMessage?.()?.capabilities?.tmuxDelta) return;
  const frame = captureTarget(client, target, depth);
  void frame.catch(() => undefined); // The user may leave before the route mounts.
  const opening = { client, depth, at: Date.now(), frame };
  openings.set(target, opening);
  setTimeout(() => {
    if (openings.get(target) === opening) openings.delete(target);
  }, 500);
}

export function initialPaneFrame(client: DaemonClient, target: PaneTarget, depth: number, previous?: Base) {
  const opening = openings.get(target);
  openings.delete(target);
  if (opening?.client === client && opening.depth === depth && Date.now() - opening.at < 500) {
    return opening.frame;
  }
  return captureTarget(client, target, depth, previous);
}

export function paneSnapshot(frame: Reply) {
  const colors = frame as Reply & { defaultFg?: string | null; defaultBg?: string | null };
  return {
    content: frame.content ?? "",
    delta: frame.delta,
    streaming: frame.streaming,
    contentHash: frame.error ? undefined : frame.contentHash ?? undefined,
    error: frame.error ?? null,
    defaultFg: colors.defaultFg ?? null,
    defaultBg: colors.defaultBg ?? null,
    paneCols: frame.paneCols ?? null,
    cursor: frame.cursor,
    piPaging: frame.piPaging === true,
  };
}
