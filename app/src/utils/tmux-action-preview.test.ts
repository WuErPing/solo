import { describe, expect, it } from "vitest";
import type { TmuxAssistJob } from "@server/generated/protocol-schemas";
import { actionTitle, previewTarget } from "./tmux-action-preview";

const source = { sessionName: "66", paneId: "%63", panePid: 12555 };
const job: TmuxAssistJob = {
  id: "job", status: "review", revision: 1, index: 0, detail: "", destination: source,
  program: "codex", actions: [{ kind: "send_text", value: "hello" }, { kind: "wait", value: "Ready" }],
};

describe("tmux action targets", () => {
  it("binds the verified program to the prepared action only", () => {
    expect(previewTarget(job, source, true, 0).label).toBe("Codex（当前会话）");
    expect(previewTarget(job, source, true, 1).label).toBe("当前会话");
  });

  it("does not call another pane in the same tmux session the current recipient", () => {
    const other = { ...job, destination: { ...source, paneId: "%88", panePid: 8 } };
    expect(previewTarget(other, source, true).label).toBe("Codex（本会话的其他窗格）");
    expect(previewTarget({ ...job, destination: { ...source, panePid: 15 } }, source, true).label)
      .toContain("窗格进程已变化");
  });

  it("keeps an unverified future destination anonymous until its own review", () => {
    const future = { ...job, actions: [...job.actions!, { kind: "switch_pane", pane: "%90" }] };
    const target = previewTarget(future, source, true, 2);
    expect(target.label).toBe("其他窗格");
    expect(target.details).toBe("窗格 %90");
  });

  it.each(["switch_window", "switch_pane", "wait", "send_key", "select_option", "run_command", "send_text"])(
    "describes %s without exposing its operation name", (kind) => {
      for (const zh of [true, false]) {
        const label = actionTitle({ kind }, "Codex", zh);
        expect(label).toContain("Codex");
        expect(label).not.toContain(kind);
      }
    });
});
