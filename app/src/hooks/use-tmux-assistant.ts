import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import type { TmuxAssistPayload, TmuxAssistRequest } from "@server/generated/protocol-schemas";
import { TmuxPaneVerified } from "@/contexts/tmux-pane-verified";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { resolveLivePane } from "./use-tmux-pane-input";
import { assistantModelId, useAssistantPreferences } from "@/stores/tmux-assistant";
import { paneKey, useTmuxRecoveryStore, type PaneDraft, type PaneTarget } from "@/stores/tmux-recovery-store";
import { withLiveTmuxClient } from "@/utils/tmux-rpc";
import { parseContextOptions, stripAnsi } from "@/utils/tmux-option-parser";

export function suggestAction(content: string) {
  const tail = stripAnsi(content.slice(-3000)).trim().split("\n").slice(-10).join("\n");
  if (/password|passphrase|otp|verification code|token|密码|验证码/i.test(tail)) return "";
  if (parseContextOptions(tail).length) return "Explain these options";
  if (/failed|exception|error:|panic:|失败|错误/i.test(tail)) return "Explain this error";
  if (/\[y\/n\]|proceed\?|approve this|需要确认/i.test(tail)) return "Explain this permission request";
  if (/working…|esc to (interrupt|stop)/i.test(tail)) return "Summarize progress";
  return "";
}

type Operation = "start" | "status" | "confirm" | "cancel" | "clear" | "edit";
interface Snapshot { pane: string; data?: TmuxAssistPayload; error?: string; supported?: boolean }
function useAssistantRpc(agent: PaneTarget | null, enabled: boolean, refetch: () => void) {
  const pane = agent ? paneKey(agent) : "";
  const serverId = agent?.serverId ?? "";
  const target = useMemo(() => ({
    paneId: agent?.paneId ?? "", panePid: agent?.panePid ?? 0, sessionName: agent?.sessionName ?? "",
  }), [agent?.paneId, agent?.panePid, agent?.sessionName]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [pending, setPending] = useState(false);
  const flight = useRef<Operation | null>(null);
  const sequence = useRef(0);
  const generation = useRef(0);
  const current = snapshot?.pane === pane ? snapshot : undefined;
  const data = current?.data;
  const job = data?.job;
  const status = job?.status ?? "";
  const review = status === "review" || status === "confirm";
  const running = ["planning", "running", "sending", "waiting"].includes(status);
  const active = running || review;
  const refresh = useRef(refetch);
  useEffect(() => { refresh.current = refetch; }, [refetch]);

  const request = useCallback(async (op: Operation, fields?: Partial<TmuxAssistRequest>) => {
    if (!enabled || (flight.current && (flight.current !== "status" || op === "status"))) return;
    const token = ++sequence.current;
    const version = generation.current;
    flight.current = op;
    if (op !== "status") setPending(true);
    try {
      const reply = await withLiveTmuxClient(serverId, async (client) => {
        if (!client.getLastServerInfoMessage?.()?.capabilities?.tmuxAssistant) return null;
        return client.terminal.tmuxAssist({ op, target, ...fields });
      }, { retry: false });
      if (generation.current !== version || token !== sequence.current) return;
      if (!reply) {
        setSnapshot({ pane, supported: false, error: op === "status" ? undefined : "Update this host to use AI." });
        return;
      }
      setSnapshot({ pane, data: reply, supported: true, error: reply.error });
      if (["succeeded", "failed", "unknown", "delivered"].includes(reply.job.status)) void refresh.current();
      return reply.error ? undefined : reply.job;
    } catch {
      if (generation.current === version && token === sequence.current) {
        setSnapshot((prev) => ({ ...(prev?.pane === pane ? prev : {}), pane,
          error: "Could not verify assistant status. Check the pane before retrying." }));
      }
      return;
    } finally {
      if (generation.current === version && token === sequence.current) {
        flight.current = null;
        setPending(false);
      }
    }
  }, [enabled, pane, serverId, target]);

  // Refresh model availability after returning from this host's provider settings.
  useFocusEffect(useCallback(() => {
    if (enabled) void request("status");
  }, [enabled, request]));

  useEffect(() => {
    if (!enabled) return;
    let done = false;
    let unsubscribe: (() => void) | undefined;
    const version = generation.current;
    void withLiveTmuxClient(serverId, async (client) => {
      if (done) return;
      unsubscribe = client.on?.("tmux/pane_changed", (m) => {
        if (m.payload.assistantStatus && m.payload.paneIds.includes(target.paneId)) void request("status");
      });
    }, { retry: false }).catch(() => undefined);
    return () => {
      done = true;
      generation.current = version + 1;
      flight.current = null;
      unsubscribe?.();
    };
  }, [enabled, serverId, target, request]);

  useEffect(() => {
    if (!enabled || !running) return;
    const timer = setInterval(() => void request("status"), status === "waiting" ? 3000 : 1000);
    return () => clearInterval(timer);
  }, [enabled, running, status, request]);

  return { current, setSnapshot, generation, data, job, status, active, review, pending, request, target };
}

type AssistantMode = "direct" | "assist" | "auto";

function inputMode(enabled: boolean, mode: AssistantMode, configured: boolean, supported?: boolean) {
  const usesAI = enabled && mode !== "direct" && (configured || supported !== false);
  const placeholder = usesAI && supported ? "Ask AI or send directly…" :
    usesAI && supported === false ? "AI unavailable · arrow sends directly" : "Type a command...";
  return { usesAI, placeholder, hidden: !enabled || (supported === false && !usesAI) };
}

function canOpenPane(job: TmuxAssistPayload["job"] | undefined, paneId: string, active: boolean) {
  return !active && job?.destination && job.destination.paneId !== paneId;
}

function isSetupJob(job?: TmuxAssistPayload["job"]) {
  // Older hosts also persist the original failure in the pane's journal.
  return job?.status === "needs_model" || (job?.status === "failed" &&
    job.detail === "Select a host model to interpret this request, or use Direct.");
}

function assistantDisplay(current: Snapshot | undefined, selected: string, dismissed: string) {
  const data = current?.data;
  const job = data?.job;
  const model = data?.models?.find((m) => m.id === selected);
  const missingModel = !!data && !!selected && !model;
  const setupJob = isSetupJob(job);
  const rejected = current?.error === "Model changed. Review assistant settings.";
  const modelChanged = rejected && missingModel;
  const visible = modelChanged || (!!job?.status && dismissed !== job.id && !(setupJob && model));
  return {
    model, missingModel, visible, needsModel: modelChanged || (setupJob && !model),
    error: rejected ? undefined : current?.error,
  };
}

export function useTmuxAssistant(
  agent: (PaneTarget & { serverLabel: string }) | null, draft: PaneDraft, content: string, refetch: () => void,
  setText: (value: string) => void, direct: () => void,
) {
  const verified = useContext(TmuxPaneVerified);
  const serverId = agent?.serverId ?? "";
  const { prefs, change, configured } = useAssistantPreferences(serverId);
  const pane = agent ? paneKey(agent) : "";
  const enabled = verified && !!pane && prefs.enabled;
  const { current, setSnapshot, generation, data, job, status, active, review, pending, request, target } =
    useAssistantRpc(agent, enabled, refetch);
  const busy = pending || ["sending", "unknown"].includes(draft.status);
  const [panel, setPanel] = useState<"options" | "history" | "selected" | "none">("none");
  const [dismissed, setDismissed] = useState("");
  const selected = assistantModelId(prefs, data?.models);
  const display = assistantDisplay(current, selected, dismissed);
  const submitted = useRef<{ pane: string; revision?: number; text: string; id: string } | null>(null);
  useEffect(() => {
    const sent = submitted.current;
    if (!sent || sent.pane !== pane || job?.id !== sent.id || !["waiting", "delivered", "succeeded", "answer"].includes(status)) return;
    submitted.current = null;
    const latest = useTmuxRecoveryStore.getState().drafts[pane];
    if (latest?.revision === sent.revision && latest?.text === sent.text) setText("");
  }, [job?.id, status, pane, setText]);

  const handle = job ? { runId: job.id, revision: job.revision } : {};
  const start = async (message = draft.text, model = selected) => {
    if (!enabled || busy || active) return;
    if (prefs.model === undefined && !data && current?.supported !== false) {
      setPanel("options");
      void request("status");
      return;
    }
    if (!message.trim() || display.missingModel) { setPanel("options"); return; }
    setPanel("none");
    // Remember the first deliberate use so a downgraded host cannot
    // redirect an AI instruction to the shell on the next connection.
    if (!configured && current?.supported) change({ mode: prefs.mode });
    const version = generation.current;
    const accepted = await request("start", { message, mode: prefs.mode === "auto" ? "auto" : "assist",
      model, lines: prefs.lines, maxSteps: prefs.maxSteps });
    if (accepted && generation.current === version && message === draft.text) {
      submitted.current = { pane, id: accepted.id, text: message, revision: draft.revision };
    }
  };
  const suggestion = useMemo(() => prefs.suggestions ? suggestAction(content) : "", [prefs.suggestions, content]);
  const { usesAI, placeholder, hidden } = inputMode(prefs.enabled, prefs.mode, configured, current?.supported);
  const dismiss = (id: string) => {
    setDismissed(id);
    setSnapshot((prev) => prev && { ...prev, error: undefined });
  };
  const openPane = async () => {
    if (!enabled || !job?.destination || !agent) return;
    const version = generation.current;
    const dest = { ...job.destination, serverId };
    try {
      const live = await withLiveTmuxClient(serverId, (client) => resolveLivePane(client, dest));
      if (generation.current === version) useTmuxAgentStore.getState().setSelectedAgent({ ...live, serverId, serverLabel: agent.serverLabel });
    } catch {
      if (generation.current === version) setSnapshot((prev) => ({ ...prev, pane, error: "Destination no longer available." }));
    }
  };

  return {
    source: target, serverId, prefs, change, data, job, status, active, busy, enabled, review, panel, setPanel, pending, hidden: hidden || !pane,
    openPane: canOpenPane(job, target.paneId, active) ? openPane : undefined,
    ...display, start, dismiss, hasDraft: !!draft.text.trim(),
    suggestion: !draft.text && !active && !!display.model ? suggestion : "",
    submit: usesAI ? () => void start() : direct,
    placeholder,
    confirm: () => request("confirm", handle),
    edit: (message: string) => request("edit", { ...handle, message }),
    cancel: () => request("cancel", handle),
    retry: () => request("status"),
    clear: () => request("clear", handle),
  };
}
export type TmuxAssistant = ReturnType<typeof useTmuxAssistant>;
