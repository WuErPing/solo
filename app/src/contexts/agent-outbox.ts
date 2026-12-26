import type { DaemonClient } from "@server/client/daemon-client";
import { splitComposerAttachmentsForSubmit } from "@/components/composer-attachments";
import { useSessionStore, type QueuedMessage } from "@/stores/session-store";
import { UnconfirmedDeliveryError, type createSendAgentMessage } from "./agent-operations";

type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, data: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

const writes = new Map<string, Promise<void>>();
const read = (serverId: string) => useSessionStore.getState().sessions[serverId]?.queuedMessages;

function serialize(serverId: string, operation: () => Promise<void>, onError: () => void) {
  const pending = (writes.get(serverId) ?? Promise.resolve()).catch(() => {}).then(operation);
  writes.set(serverId, pending);
  void pending.catch(onError);
}

// Use one ordered writer per host. Restoring state never sends a prompt.
export function attachOutbox(serverId: string, storage: Storage, onError: () => void) {
  const key = "solo.outbox.v1." + serverId;
  let active = true;
  let hydrated = false;
  const save = (queues: Map<string, QueuedMessage[]>) => {
    const entries = [...queues].filter(([, items]) => items.length);
    serialize(
      serverId,
      () =>
        entries.length ? storage.setItem(key, JSON.stringify(entries)) : storage.removeItem(key),
      onError,
    );
  };
  let loading = false;
  const hydrate = () => {
    if (hydrated || loading) return;
    loading = true;
    serialize(
      serverId,
      async () => {
        const data = await storage.getItem(key);
        if (!active) return;
        const current = read(serverId);
        if (!current) return;
        const merged = new Map(current);
        if (data) {
          const records: [string, QueuedMessage[]][] = JSON.parse(data);
          for (const [agentId, items] of records) {
            const live = current.get(agentId) ?? [];
            const restored = items
              .filter((item) => !live.some((m) => m.id === item.id))
              .map(
                (item): QueuedMessage => ({
                  ...item,
                  status:
                    item.status === "sending"
                      ? "unknown"
                      : item.status === "stopping"
                        ? "paused"
                        : (item.status ?? "paused"),
                }),
              );
            merged.set(agentId, [...restored, ...live]);
          }
          useSessionStore.getState().setQueuedMessages(serverId, merged);
        }
        hydrated = true;
        if (current.size) save(merged);
      },
      () => {
        loading = false;
        onError();
      },
    );
  };
  hydrate();
  const unsubscribe = useSessionStore.subscribe(
    (state) => state.sessions[serverId]?.queuedMessages,
    (queues) => {
      if (!queues) return;
      if (hydrated) save(queues);
      else hydrate();
    },
  );
  return () => {
    active = false;
    unsubscribe();
  };
}

export async function flushOutbox(serverId: string) {
  // Hydration can append a write when a prompt is submitted during startup.
  const first = writes.get(serverId);
  await first;
  if (first !== writes.get(serverId)) await writes.get(serverId);
}

function update(
  serverId: string,
  agentId: string,
  change: (items: QueuedMessage[]) => QueuedMessage[],
) {
  useSessionStore.getState().setQueuedMessages(serverId, (prev) => {
    const next = new Map(prev);
    next.set(agentId, change(prev.get(agentId) ?? []));
    return next;
  });
}

function settle(serverId: string, agentId: string, id: string, status?: QueuedMessage["status"]) {
  update(serverId, agentId, (items) =>
    status
      ? items.map((m) => (m.id === id ? { ...m, status } : m))
      : items.filter((m) => m.id !== id),
  );
}

export function isDelivering(item: QueuedMessage) {
  return item.status === "sending" || item.status === "stopping";
}

export function pauseQueuedMessages(serverId: string, agentId: string, includeReplacement = false) {
  const pause = (item: QueuedMessage) =>
    !item.status || (includeReplacement && item.status === "stopping");
  if (!read(serverId)?.get(agentId)?.some(pause)) return;
  update(serverId, agentId, (items) =>
    items.map((item) => (pause(item) ? { ...item, status: "paused" } : item)),
  );
}

// Keep the replacement message reserved while the previous turn stops.
// A cancel acknowledgement alone does not imply the agent is ready.
async function stopBeforeSend(serverId: string, agentId: string, client: DaemonClient) {
  const agent = () => useSessionStore.getState().sessions[serverId]?.agents.get(agentId);
  if (agent()?.status === "running") await client.cancelAgent(agentId);
  if (agent()?.status === "running") {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error("Stop not confirmed. Message kept for retry."));
      }, 5000);
      const unsubscribe = useSessionStore.subscribe(
        () => agent()?.status,
        (status) => {
          if (status === "running") return;
          clearTimeout(timeout);
          unsubscribe();
          resolve();
        },
      );
    });
  }
  const current = agent();
  if (current?.status !== "idle" || current.archivedAt || current.pendingPermissions?.length) {
    throw new Error("Agent is not ready. Message kept for retry.");
  }
}

export async function deliverMessage(
  serverId: string,
  agentId: string,
  item: QueuedMessage,
  send: ReturnType<typeof createSendAgentMessage>,
  interrupt?: DaemonClient,
) {
  const queue = read(serverId)?.get(agentId) ?? [];
  const existing = queue.find((m) => m.id === item.id);
  if (existing?.status === "unknown" || queue.some(isDelivering)) {
    throw new Error("A message is awaiting confirmation.");
  }
  let sending: QueuedMessage = { ...item, status: interrupt ? "stopping" : "sending" };
  const isReserved = () => read(serverId)?.get(agentId)?.includes(sending);
  update(serverId, agentId, (items) =>
    existing ? items.map((m) => (m.id === item.id ? sending : m)) : [sending, ...items],
  );
  try {
    await flushOutbox(serverId);
    if (!isReserved()) throw new Error("Session changed");
    if (interrupt) {
      await stopBeforeSend(serverId, agentId, interrupt);
      if (!isReserved())
        throw new Error("Replacement message paused");
      sending = { ...sending, status: "sending" };
      update(serverId, agentId, (items) => items.map((m) => (m.id === item.id ? sending : m)));
      await flushOutbox(serverId);
      if (!isReserved()) throw new Error("Session changed");
    }
    const payload = splitComposerAttachmentsForSubmit(item.attachments);
    await send(agentId, item.text, payload.images, payload.attachments, item.id);
    settle(serverId, agentId, item.id);
  } catch (error) {
    if (!isReserved()) throw error;
    const unknown = error instanceof UnconfirmedDeliveryError;
    settle(serverId, agentId, item.id, unknown ? "unknown" : "failed");
    if (unknown && await confirmIfOnline(serverId, agentId, item.id)) return;
    throw error;
  }
}

async function confirmIfOnline(serverId: string, agentId: string, id: string) {
  const client = useSessionStore.getState().sessions[serverId]?.client;
  if (client?.getConnectionState?.().status !== "connected") return false;
  return checkReceipt(serverId, client, agentId, id).catch(() => false);
}

export async function checkReceipt(
  serverId: string,
  client: DaemonClient,
  agentId: string,
  id: string,
) {
  const info = client.getLastServerInfoMessage?.();
  if (info && !info.capabilities?.agentMessageReceipts) {
    throw new Error(
      "This host cannot check receipts. Review the conversation before removing the message.",
    );
  }
  const accepted = await client.agents.hasMessageReceipt(agentId, id);
  const current = read(serverId)
    ?.get(agentId)
    ?.find((m) => m.id === id);
  if (current?.status === "unknown") {
    settle(serverId, agentId, id, accepted ? undefined : "paused");
  }
  return accepted;
}

export async function reconcileReceipts(serverId: string, client: DaemonClient) {
  try {
    await flushOutbox(serverId);
    for (const [agentId, items] of read(serverId) ?? []) {
      for (const item of items) {
        if (item.status === "unknown") await checkReceipt(serverId, client, agentId, item.id);
      }
    }
  } catch {
    // An offline or legacy host cannot confirm delivery. Keep the original ID.
  }
}
