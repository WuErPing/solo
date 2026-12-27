import { type LoopTemplateDetailPayload, loopTemplateDetailQueryKey, loopTemplatesQueryKey } from "./use-loop-templates";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { LoopRecord } from "@server/server/loop/rpc-schemas";
import type { AgentSessionConfig } from "@server/shared/agent-session-config";

import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { loopsQueryKey } from "./use-loops";

export interface CreateLoopInput {
  templateID?: string;
  prompt: string;
  cwd: string;
  name?: string | null;
  verifyPrompt?: string | null;
  verifyChecks?: string[];
  sleepMs?: number;
  maxIterations?: number;
  maxTimeMs?: number;
  agentTemplate?: AgentSessionConfig | null;
  workerAgentTemplate?: AgentSessionConfig | null;
  verifierAgentTemplate?: AgentSessionConfig | null;
}

export interface CreateLoopResult {
  createLoop: (input: CreateLoopInput) => Promise<LoopRecord>;
  isCreating: boolean;
}

export function useCreateLoop({ serverId }: { serverId: string }): CreateLoopResult {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();

  const mutation = useMutation({
    networkMode: "always",
    mutationFn: async (input: CreateLoopInput): Promise<LoopRecord> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.loopRun({
        ...(input.templateID ? { templateID: input.templateID } : {}),
        prompt: input.prompt,
        cwd: input.cwd,
        name: input.name ?? null,
        verifyPrompt: input.verifyPrompt ?? null,
        verifyChecks: input.verifyChecks,
        sleepMs: input.sleepMs,
        maxIterations: input.maxIterations,
        maxTimeMs: input.maxTimeMs,
        agentTemplate: input.agentTemplate ?? null,
        workerAgentTemplate: input.workerAgentTemplate ?? null,
        verifierAgentTemplate: input.verifierAgentTemplate ?? null,
      });
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (!payload.loop) {
        throw new Error("Loop creation failed");
      }
      return payload.loop;
    },
    onSuccess: async (record) => {
      const key = loopTemplateDetailQueryKey(serverId, record.templateID || record.id);
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<LoopTemplateDetailPayload>(key, (prev) =>
        prev?.template ? {
          ...prev,
          latestRecord: record,
          template: { ...prev.template, latestStatus: record.status },
        } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: loopTemplatesQueryKey(serverId) });
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: loopsQueryKey(serverId) });
    },
  });

  const createLoop = useCallback(
    async (input: CreateLoopInput): Promise<LoopRecord> => {
      return mutation.mutateAsync(input);
    },
    [mutation],
  );

  return { createLoop, isCreating: mutation.isPending };
}
