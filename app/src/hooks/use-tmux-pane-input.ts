import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { confirmDialog } from "@/utils/confirm-dialog";
import { TmuxPaneVerified, VerifiedPane, type PaneConnection } from "@/contexts/tmux-pane-verified";
import type { DaemonClient } from "@server/client/daemon-client";
import type { TmuxAgentOrPane } from "@/hooks/use-tmux-agents";
import {
  emptyDraft,
  paneKey,
  type PaneTarget,
  useTmuxRecoveryStore,
} from "@/stores/tmux-recovery-store";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";
import { PaneVerificationError } from "./tmux-frame";

export async function resolveLivePane(client: DaemonClient, target: PaneTarget) {
  const list = await client.tmuxListAgents();
  if (list.error) throw new Error(list.error);
  const pane = [...(list.agents ?? []), ...(list.otherPanes ?? [])].find(
    (candidate) =>
      candidate.paneId === target.paneId &&
      candidate.panePid === target.panePid &&
      candidate.sessionName === target.sessionName,
  );
  if (!pane) throw new PaneVerificationError();
  return pane;
}

function checkInputClient(connection: PaneConnection | undefined, client: DaemonClient) {
  if (connection && connection.client !== client) {
    connection.reconnect();
    throw new Error("Pane connection changed before sending.");
  }
}

function checkLegacyInput(mode: string, data: string) {
  if (mode === "key" && ["PageUp", "PageDown", "C-End"].includes(data)) {
    throw new Error("Reconnect to a host that supports guarded Pi paging.");
  }
  // Older daemons interpret single words such as "Enter" as keys.
  // Keep their live identity check and fail closed for ambiguous text.
  if (
    mode !== "key" &&
    /^(?:-|.*[;]$|[CMS]-|F\d+$|Enter$|Tab$|BTab$|Escape$|Up$|Down$|Left$|Right$|Home$|End$|BSpace$|Space$|Delete$|Insert$|PageUp$|PageDown$)/i.test(
      data,
    )
  ) {
    throw new Error("Update this host to send this input literally.");
  }
}

function failureState(error: unknown, dispatched: boolean, raw: boolean) {
  if (raw || (dispatched && !(error instanceof Error && error.name === "NotDispatchedError"))) {
    return { status: "unknown" as const };
  }
  return {
    status: "failed" as const,
    error: error instanceof Error ? error.message : "Pane unavailable",
  };
}

function outcomeBlocked(raw: boolean, status: string) {
  return status === "unknown" || (!raw && status === "sending");
}

// Reserve a slot before yielding. While one packet is awaiting a receipt,
// adjacent raw bytes share the next slot. Shortcuts and drafts are barriers.
function createPaneWriter(target: string) {
  let pending: Promise<void> | undefined;
  let batch: { keys: string } | undefined;
  return async (keys: string, raw: boolean, write: (data: string) => Promise<void>) => {
    if (!target) return;
    if (raw && batch) {
      batch.keys += keys;
      return pending;
    }
    const previous = pending;
    const slot = { keys };
    batch = raw ? slot : undefined;
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    pending = done;
    try {
      if (previous) await previous;
      if (batch === slot) batch = undefined;
      await write(slot.keys);
    } finally {
      if (pending === done) pending = undefined;
      release();
    }
  };
}

interface LiveInput {
  program: string;
  guard: string;
  blocked: boolean;
}

export function useTmuxPaneInput(agent: TmuxAgentOrPane | null, refetch: () => void, live?: LiveInput) {
  const expectedProgram = live?.program;
  const verified = useContext(TmuxPaneVerified);
  const key = agent ? paneKey(agent) : "";
  const connection = useContext(VerifiedPane);
  const permitted = !live?.blocked && (!connection || paneKey(connection.target) === key);
  const write = useMemo(() => createPaneWriter(key), [key]);
  const draft = useTmuxRecoveryStore((state) => state.drafts[key] ?? emptyDraft);
  const update = useTmuxRecoveryStore((state) => state.update);
  // A fresh check can approve the same key. Queued input from before the
  // interruption must still expire, even if the first receipt arrives late.
  const active = useRef<{ key: string } | null>(null);
  useLayoutEffect(() => {
    active.current = verified && permitted ? { key } : null;
    return () => {
      active.current = null;
    };
  }, [key, verified, expectedProgram, permitted, live?.guard, connection]);

  const setInputText = useCallback((text: string) => update(key, { text }), [key, update]);
  const dismiss = useCallback(
    () => update(key, { status: "idle", error: undefined }),
    [key, update],
  );
  useEffect(() => {
    if (draft.status !== "sent") return;
    const id = setTimeout(dismiss, 1800);
    return () => clearTimeout(id);
  }, [draft.status, dismiss]);

  const sendKeys = useCallback(
    async (keys: string, sendEnter = false, source: "draft" | "shortcut" | "raw" | "page" = "shortcut") => {
      const session = active.current;
      if (!agent || !keys || session?.key !== key) return;
      const current = () => useTmuxRecoveryStore.getState().drafts[key] ?? emptyDraft;
      const previous = current();
      const raw = source === "raw";
      if (outcomeBlocked(raw, previous.status)) return;
      // Reading the shared viewport must not flash a delivery banner or resize the terminal.
      const reportDelivery = !raw && source !== "page";
      if (reportDelivery) update(key, { status: "sending", error: undefined });
      await write(keys, raw, async (data) => {
        let dispatched = false;
        try {
          if (current().status === "unknown") return;
          const receipt = await withLiveTmuxClient(
            agent.serverId,
            async (client) => {
              checkInputClient(connection, client);
              const capabilities = client.getLastServerInfoMessage?.()?.capabilities;
              const guarded = capabilities?.guardedTmuxInput;
              const paste = !!expectedProgram && source === "draft" && /[\r\n]/.test(data);
              const mode = paste ? "paste" : raw ? "raw" : sendEnter ? "text" : "key";
              if (expectedProgram && (!guarded || !capabilities?.tmuxGrid)) throw new Error("Reconnect to this host before sending.");
              if (!guarded) {
                checkLegacyInput(mode, data);
                await resolveLivePane(client, agent);
              }
              if (active.current !== session) throw new Error("Pane connection changed before sending.");
              dispatched = true;
              if (guarded) {
                const { paneId, panePid, sessionName } = agent;
                return client.terminal.tmuxSendInput({
                  paneId,
                  panePid,
                  sessionName,
                  keys: paste ? data.replace(/\r\n?/g, "\n") : data,
                  ...(expectedProgram ? { expectedProgram } : {}),
                  sendEnter,
                  mode,
                });
              }
              return client.tmuxSendKeys(agent.paneId, data, sendEnter);
            },
            { retry: false },
          );
          if (receipt.error) {
            // A gap in a raw byte stream could turn the next Enter into a
            // different command. Require review before any further writes.
            update(key, { status: raw ? "unknown" : "failed", error: receipt.error });
            return;
          }
        } catch (error) {
          update(key, failureState(error, dispatched, raw));
          return;
        }
        if (reportDelivery) {
          update(key, {
            status: "sent",
            ...(source === "draft" && current().revision === previous.revision ? { text: "" } : {}),
          });
        }
        if (active.current === session) void refetch();
      });
    },
    [agent, key, update, refetch, write, expectedProgram, connection],
  );

  const submit = useCallback(() => {
    if (!draft.text.trim()) return;
    if (!expectedProgram || !/[\n\r]/.test(draft.text)) {
      void sendKeys(draft.text, true, "draft");
      return;
    }
    const session = active.current;
    void confirmDialog({
      title: "Send multiple lines?",
      message: "Programs without bracketed paste may execute each line separately.",
      confirmLabel: "Paste and send",
    }).then((ok) => {
      if (ok && session && active.current === session &&
        useTmuxRecoveryStore.getState().drafts[key]?.revision === draft.revision) {
        void sendKeys(draft.text, true, "draft");
      }
    });
  }, [draft.text, draft.revision, sendKeys, expectedProgram, key]);
  const disabled = !permitted || !verified || !draft.text.trim() || draft.status === "sending" || draft.status === "unknown";
  return { draft, inputText: draft.text, setInputText, sendKeys, submit, disabled, dismiss };
}
