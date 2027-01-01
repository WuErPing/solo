import { expect, it, vi } from "vitest";
import { applyPaneDelta, beginPaneOpen, initialPaneFrame } from "./tmux-frame";

it("applies only the expected base, preserving ANSI, blank lines and history", () => {
  const previous = { content: "drop\n你\nold\n\n", contentHash: "a" };
  const patch = { base: "a", drop: 1, keep: 1, rows: ["\x1b[32mnew"], tail: 2 };
  expect(applyPaneDelta(previous, patch)).toBe("你\n\x1b[32mnew\n\n");
  expect(applyPaneDelta(previous, { ...patch, base: "other" })).toBeNull();
  expect(applyPaneDelta(previous, { ...patch, keep: 5 })).toBeNull();
  expect(applyPaneDelta(undefined, patch)).toBeNull();
});

it("overlaps the verified first capture with navigation, once per selection and connection", async () => {
  const target = { serverId: "s", paneId: "%1", panePid: 1, sessionName: "one" };
  const read = vi.fn(async () => ({ pane: target, content: "prompt", cursor: { panePid: 1 } }));
  const client = {
    getLastServerInfoMessage: () => ({ capabilities: { tmuxDelta: true } }),
    terminal: { tmuxCapturePane: read },
  } as unknown as Parameters<typeof initialPaneFrame>[0];
  beginPaneOpen(client, target, 200);
  expect(read).toHaveBeenCalledOnce();
  await initialPaneFrame(client, target, 200);
  expect(read).toHaveBeenCalledOnce();
  await initialPaneFrame(client, target, 200);
  expect(read).toHaveBeenCalledTimes(2);
  beginPaneOpen(client, target, 200);
  await initialPaneFrame({ ...client } as typeof client, target, 200);
  expect(read).toHaveBeenCalledTimes(4);
});
