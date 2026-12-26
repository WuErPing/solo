import {
  attachOutbox,
  deliverMessage,
  flushOutbox,
  reconcileReceipts,
  pauseQueuedMessages,
} from "./agent-outbox";
import type { DaemonClient } from "@server/client/daemon-client";
import { it, vi, expect } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { createSendAgentMessage } from "./agent-operations";
import { createApplyAuthoritativeAgentSnapshot } from "./session-agent-sync";

for (const mode of ["normal", "reject", "missing", "stale", "error", "closed", "canceled"]) {
  it("keeps the queue until confirmed · " + mode, async () => {
    const sid = "probe" + mode,
      id = "a";
    let wire = 0;
    const client = {
      sendAgentMessage: async (_: string, __: string, { messageId }: { messageId: string }) => {
        expect(messageId).toBe("m1");
        wire++;
        if (mode === "reject") throw Error("injected disconnected");
      },
    } as unknown as DaemonClient;
    const st = useSessionStore.getState();
    st.initializeSession(sid, client);
    const read = () => useSessionStore.getState().sessions[sid]!;
    const cur = {
      id,
      status: "running",
      updatedAt: new Date(200),
      pendingPermissions: [],
    } as unknown as Agent;
    st.setAgents(sid, () => new Map([[id, cur]]));
    st.setQueuedMessages(
      sid,
      () =>
        new Map([
          [
            id,
            [
              { id: "m1", text: "one", attachments: [] },
              { id: "m2", text: "two", attachments: [] },
            ],
          ],
        ]),
    );
    const send = createSendAgentMessage({
      serverId: sid,
      client: mode === "missing" ? null : client,
      setAgentStreamHead: st.setAgentStreamHead,
      setAgentStreamTail: st.setAgentStreamTail,
      getCurrentHead: () => read().agentStreamHead.get(id),
      getAgent: () => undefined,
      onError: vi.fn(),
    });
    const previous = new Map<string, Agent["status"]>([[id, "running"]]);
    const apply = createApplyAuthoritativeAgentSnapshot({
      serverId: sid,
      queryClient: {} as import("@tanstack/react-query").QueryClient,
      setAgents: st.setAgents,
      setAgentLastActivity: vi.fn(),
      setPendingPermissions: st.setPendingPermissions,
      sendAgentMessageRef: { current: send },
      previousAgentStatusRef: { current: previous },
    });
    apply({
      ...cur,
      attentionReason: mode === "canceled" ? null : "finished",
      status: ["closed", "error"].includes(mode) ? mode : "idle",
      updatedAt: new Date(mode === "stale" ? 100 : 300),
    } as Agent);
    expect(read().queuedMessages.get(id)?.length).toBe(2);
    await vi.waitFor(() => {
      const items = read().queuedMessages.get(id)!;
      expect(items.map((m) => m.id)).toEqual(mode === "normal" ? ["m2"] : ["m1", "m2"]);
      expect(items[0].status).toBe(
        mode === "reject"
          ? "unknown"
          : mode === "missing"
            ? "failed"
            : ["canceled", "error", "closed"].includes(mode)
              ? "paused"
              : undefined,
      );
    });
    expect(wire).toBe(["normal", "reject"].includes(mode) ? 1 : 0);
    if (mode === "stale") expect(previous.get(id)).toBe("running");
    st.clearSession(sid);
  });
}

function createStorage() {
  const records = new Map<string, string>();
  return {
    getItem: async (key: string) => records.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      records.set(key, value);
    },
    removeItem: async (key: string) => {
      records.delete(key);
    },
  };
}

it("persists before dispatch and checks receipts after restart without replay across hosts", async () => {
  const storage = createStorage();
  const state = useSessionStore.getState();
  const id = "same-agent";
  const item = { id: "same-id", text: "one", attachments: [] };
  const hosts = ["host-a", "host-b"];
  const clients = hosts.map((_, i) => ({
    agents: { hasMessageReceipt: vi.fn(async () => i === 0) },
    sendAgentMessage: vi.fn(),
  }));
  const attach = hosts.map((sid, i) => () => {
    state.initializeSession(sid, clients[i] as unknown as DaemonClient);
    const detach = attachOutbox(sid, storage, vi.fn());
    return () => {
      detach();
      state.clearSession(sid);
    };
  });
  await Promise.all(
    hosts.map(async (sid, i) => {
      const close = attach[i]();
      const send = vi.fn(async () => {
        const data = await storage.getItem("solo.outbox.v1." + sid);
        expect(JSON.parse(data!)[0][1][0]).toMatchObject({ ...item, status: "sending" });
        close();
        throw new Error("simulated app exit");
      });
      await expect(deliverMessage(sid, id, item, send)).rejects.toThrow("simulated app exit");
      const finish = attach[i]();
      await reconcileReceipts(sid, clients[i] as unknown as DaemonClient);
      const queue = useSessionStore.getState().sessions[sid]?.queuedMessages.get(id);
      expect(queue).toEqual(i === 0 ? [] : [{ ...item, status: "paused" }]);
      expect(clients[i].agents.hasMessageReceipt).toHaveBeenCalledWith(id, item.id);
      expect(clients[i].sendAgentMessage).not.toHaveBeenCalled();
      await flushOutbox(sid);
      finish();
    }),
  );
});

it("retains failed messages on storage errors and never dispatches before saving", async () => {
  const sid = "write-failed",
    state = useSessionStore.getState();
  state.initializeSession(sid, {} as DaemonClient);
  const storage = createStorage();
  storage.setItem = async () => {
    throw Error("disk full");
  };
  const warn = vi.fn();
  const detach = attachOutbox(sid, storage, warn);
  await flushOutbox(sid);
  const send = vi.fn();
  const item = { id: "pending", text: "keep", attachments: [] };
  await expect(deliverMessage(sid, "a", item, send)).rejects.toThrow("disk full");
  expect(send).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalled();
  expect(useSessionStore.getState().sessions[sid]?.queuedMessages.get("a")?.[0]).toMatchObject({
    ...item,
    status: "failed",
  });
  detach();
  state.clearSession(sid);
});

it("isolates a sustained burst of interleaved writes to two hosts", async () => {
  const storage = createStorage();
  const state = useSessionStore.getState();
  await Promise.all(
    ["alpha", "beta"].map(async (sid) => {
      state.initializeSession(sid, {} as DaemonClient);
      const detach = attachOutbox(sid, storage, vi.fn());
      const ids: string[] = [];
      for (let i = 0; i < 100; i++) {
        const item = { id: "id-" + i, text: sid, attachments: [] };
        const send = async (
          _id: string,
          text: string,
          _images: unknown,
          _attachments: unknown,
          messageId?: string,
        ) => {
          expect(text).toBe(sid);
          ids.push(messageId!);
        };
        const first = deliverMessage(sid, "same", item, send);
        await expect(deliverMessage(sid, "same", item, send)).rejects.toThrow(
          "awaiting confirmation",
        );
        await first;
      }
      await flushOutbox(sid);
      expect(ids).toEqual(Array.from({ length: 100 }, (_, i) => "id-" + i));
      expect(await storage.getItem("solo.outbox.v1." + sid)).toBeNull();
      detach();
      state.clearSession(sid);
    }),
  );
});

it("retries hydration after a transient storage error", async () => {
  const sid = "read-failed";
  const state = useSessionStore.getState();
  state.initializeSession(sid, {} as DaemonClient);
  const storage = createStorage();
  const warn = vi.fn();
  vi.spyOn(storage, "getItem").mockRejectedValueOnce(new Error("read failed"));
  const close = attachOutbox(sid, storage, warn);
  await expect(flushOutbox(sid)).rejects.toThrow("read failed");
  const send = vi.fn();
  await deliverMessage(sid, "a", { id: "q", text: "retry", attachments: [] }, send);
  expect(send).toHaveBeenCalledTimes(1);
  await flushOutbox(sid);
  close();
  state.clearSession(sid);
});

it("waits for idle after an interrupt receipt before sending", async () => {
  const sid = "interrupt";
  const client = { cancelAgent: vi.fn().mockResolvedValue(undefined) } as unknown as DaemonClient;
  const state = useSessionStore.getState();
  state.initializeSession(sid, client);
  const setStatus = (status: string) =>
    state.setAgents(sid, () => new Map([["a", { id: "a", status } as Agent]]));
  setStatus("running");
  const send = vi.fn();
  const done = deliverMessage(
    sid,
    "a",
    { id: "next", text: "test", attachments: [] },
    send,
    client,
  );
  await vi.waitFor(() => expect(client.cancelAgent).toHaveBeenCalledWith("a"));
  expect(send).not.toHaveBeenCalled();
  setStatus("idle");
  await done;
  expect(send).toHaveBeenCalledTimes(1);
  state.clearSession(sid);
});

it("cancels a replacement prompt if Stop is pressed while waiting for idle", async () => {
  const sid = "stop-replacement";
  const client = { cancelAgent: vi.fn().mockResolvedValue(undefined) } as unknown as DaemonClient;
  const state = useSessionStore.getState();
  state.initializeSession(sid, client);
  const setStatus = (status: string) =>
    state.setAgents(sid, () => new Map([["a", { id: "a", status } as Agent]]));
  setStatus("running");
  const send = vi.fn();
  const done = deliverMessage(
    sid,
    "a",
    { id: "next", text: "test", attachments: [] },
    send,
    client,
  );
  await vi.waitFor(() => expect(client.cancelAgent).toHaveBeenCalledWith("a"));
  expect(send).not.toHaveBeenCalled();
  pauseQueuedMessages(sid, "a", true);
  setStatus("idle");
  await expect(done).rejects.toThrow("paused");
  expect(send).not.toHaveBeenCalled();
  state.clearSession(sid);
});
