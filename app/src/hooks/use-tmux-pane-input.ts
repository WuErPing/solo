import { useCallback, useEffect, useRef } from "react";
import type { DaemonClient } from "@server/client/daemon-client";
import type { TmuxAgentOrPane } from "@/hooks/use-tmux-agents";
import { emptyDraft, paneKey, type PaneTarget, useTmuxRecoveryStore } from "@/stores/tmux-recovery-store";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";

export async function resolveLivePane(client: DaemonClient, target: PaneTarget) {
  const list = await client.tmuxListAgents();
  if (list.error) throw new Error(list.error);
  const pane = [...(list.agents ?? []), ...(list.otherPanes ?? [])].find((candidate) =>
    candidate.paneId === target.paneId &&
    candidate.panePid === target.panePid &&
    candidate.sessionName === target.sessionName);
  if (!pane) throw new Error("Pane changed or closed. Choose a pane to continue.");
  return pane;
}

// Share a live lookup within a burst of keystrokes. Every callback awaiting
// this promise resumes in input order, even on slow or reconnecting hosts.
function usePaneCheck(key: string) {
  const pending = useRef<{ client: DaemonClient; key: string; lookup: Promise<unknown> } | null>(null);
  return useCallback((client: DaemonClient, agent: TmuxAgentOrPane) => {
    if (pending.current?.client === client && pending.current.key === key) return pending.current.lookup;
    const lookup = resolveLivePane(client, agent).finally(() => {
      if (pending.current?.lookup === lookup) pending.current = null;
    });
    pending.current = { client, key, lookup };
    return lookup;
  }, [key]);
}

export function useTmuxPaneInput(agent: TmuxAgentOrPane | null, refetch: () => void) {
  const key = agent ? paneKey(agent) : "";
  const check = usePaneCheck(key);
  const draft = useTmuxRecoveryStore((state) => state.drafts[key] ?? emptyDraft);
  const update = useTmuxRecoveryStore((state) => state.update);
  const active = useRef<string | null>(null);
  useEffect(() => {
    active.current = key;
    return () => { active.current = null; };
  }, [key]);

  const setInputText = useCallback((text: string) => update(key, { text }), [key, update]);
  const dismiss = useCallback(() => update(key, { status: "idle", error: undefined }), [key, update]);
  useEffect(() => {
    if (draft.status !== "sent") return;
    const id = setTimeout(dismiss, 1800);
    return () => clearTimeout(id);
  }, [draft.status, dismiss]);

  const sendKeys = useCallback(async (
    keys: string,
    sendEnter = false,
    source: "draft" | "shortcut" | "raw" = "shortcut",
  ) => {
    if (!agent || !keys) return;
    const current = () => useTmuxRecoveryStore.getState().drafts[key] ?? emptyDraft;
    const previous = current();
    const raw = source === "raw";
    if (previous.status === "unknown" || (!raw && previous.status === "sending")) return;
    if (!raw) update(key, { status: "sending", error: undefined });
    let dispatched = false;
    try {
      const receipt = await withLiveTmuxClient(agent.serverId, async (client) => {
        await check(client, agent);
        if (active.current !== key) throw new Error("Pane closed before sending.");
        dispatched = true;
        return client.tmuxSendKeys(agent.paneId, keys, sendEnter);
      }, { retry: false });
      if (receipt.error) {
        update(key, { status: "failed", error: receipt.error });
        return;
      }
    } catch (error) {
      update(key, dispatched
        ? { status: "unknown" }
        : { status: "failed", error: error instanceof Error ? error.message : "Pane unavailable" });
      return;
    }
    if (!raw) {
      update(key, {
        status: "sent",
        ...(source === "draft" && current().revision === previous.revision ? { text: "" } : {}),
      });
    }
    if (active.current === key) void refetch();
  }, [agent, key, update, refetch, check]);

  const submit = useCallback(() => {
    void sendKeys(draft.text.trim(), true, "draft");
  }, [draft.text, sendKeys]);
  const disabled = !draft.text.trim() || draft.status === "sending" || draft.status === "unknown";
  return { draft, inputText: draft.text, setInputText, sendKeys, submit, disabled, dismiss };
}
