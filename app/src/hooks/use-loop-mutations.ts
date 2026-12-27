import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { LoopRecord } from "@server/server/loop/rpc-schemas";
import type { AgentSessionConfig } from "@server/shared/agent-session-config";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { loopsQueryKey } from "./use-loops";
import { loopInspectQueryKey } from "./use-loop-inspect";
import { loopTemplatesQueryKey, loopTemplateDetailQueryKey } from "./use-loop-templates";

export interface LoopMutationsInput {
  serverId: string;
}

export interface UpdateLoopInput {
  loopId: string;
  name?: string | null;
  archive?: boolean | null;
  prompt?: string | null;
  cwd?: string | null;
  verifyChecks?: string[] | null;
  maxIterations?: number | null;
  agentTemplate?: AgentSessionConfig | null;
  workerAgentTemplate?: AgentSessionConfig | null;
  verifierAgentTemplate?: AgentSessionConfig | null;
}

export interface LoopMutationsResult {
  updateLoop: (input: UpdateLoopInput) => Promise<LoopRecord>;
  deleteLoop: (loopId: string) => Promise<string>;
  deleteTemplate: (templateId: string) => Promise<string>;
  stopLoop: (loopId: string) => Promise<LoopRecord>;
  isUpdating: boolean;
  isDeleting: boolean;
  isDeletingTemplate: boolean;
  isStopping: boolean;
}

export function useLoopMutations({ serverId }: LoopMutationsInput): LoopMutationsResult {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();

  const updateMutation = useMutation({
    networkMode: "always",
    mutationFn: async (input: UpdateLoopInput): Promise<LoopRecord> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.loopUpdate({
        id: input.loopId,
        ...(input.name ? { name: input.name } : {}),
        ...(input.archive != null ? { archive: input.archive } : {}),
        ...(input.prompt ? { prompt: input.prompt } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.verifyChecks ? { verifyChecks: input.verifyChecks } : {}),
        ...(input.maxIterations != null ? { maxIterations: input.maxIterations } : {}),
        ...(input.agentTemplate ? { agentTemplate: input.agentTemplate } : {}),
        ...(input.workerAgentTemplate
          ? { workerAgentTemplate: input.workerAgentTemplate }
          : {}),
        ...(input.verifierAgentTemplate
          ? { verifierAgentTemplate: input.verifierAgentTemplate }
          : {}),
      });
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (!payload.loop) {
        throw new Error("Loop not found");
      }
      return payload.loop;
    },
    onSuccess: (record, variables) => {
      void queryClient.invalidateQueries({ queryKey: loopTemplatesQueryKey(serverId) });
      void queryClient.invalidateQueries({
        queryKey: loopTemplateDetailQueryKey(serverId, record.templateID || variables.loopId),
      });
      void queryClient.invalidateQueries({
        queryKey: loopsQueryKey(serverId),
        refetchType: "all",
      });
      void queryClient.invalidateQueries({
        queryKey: loopInspectQueryKey(serverId, variables.loopId),
        refetchType: "all",
      });
    },
  });

  const deleteMutation = useMutation({
    networkMode: "always",
    mutationFn: async (loopId: string): Promise<string> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.loopDelete({ id: loopId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.id;
    },
    onSuccess: async () => {
      void queryClient.invalidateQueries({ queryKey: loopTemplatesQueryKey(serverId) });
      void queryClient.invalidateQueries({ queryKey: ["loop-template-detail", serverId] });
      await queryClient.invalidateQueries({
        queryKey: loopsQueryKey(serverId),
        refetchType: "all",
      });
    },
  });

  const deleteTemplateMutation = useMutation({
    networkMode: "always",
    mutationFn: async (templateId: string): Promise<string> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.loopTemplateDelete({ templateID: templateId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.templateID;
    },
    onSuccess: async (_data, templateId) => {
      await queryClient.invalidateQueries({
        queryKey: loopTemplatesQueryKey(serverId),
        refetchType: "all",
      });
      await queryClient.invalidateQueries({
        queryKey: loopTemplateDetailQueryKey(serverId, templateId),
        refetchType: "all",
      });
    },
  });

  const stopMutation = useMutation({
    networkMode: "always",
    mutationFn: async (loopId: string): Promise<LoopRecord> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.loopStop({ id: loopId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (!payload.loop) {
        throw new Error("Loop not found");
      }
      return payload.loop;
    },
    onSuccess: (_data, loopId) => {
      void queryClient.invalidateQueries({
        queryKey: loopsQueryKey(serverId),
        refetchType: "all",
      });
      void queryClient.invalidateQueries({
        queryKey: loopInspectQueryKey(serverId, loopId),
        refetchType: "all",
      });
    },
  });

  const updateLoop = useCallback(
    async (input: UpdateLoopInput): Promise<LoopRecord> => {
      return updateMutation.mutateAsync(input);
    },
    [updateMutation],
  );

  const deleteLoop = useCallback(
    async (loopId: string): Promise<string> => {
      return deleteMutation.mutateAsync(loopId);
    },
    [deleteMutation],
  );

  const deleteTemplate = useCallback(
    async (templateId: string): Promise<string> => {
      return deleteTemplateMutation.mutateAsync(templateId);
    },
    [deleteTemplateMutation],
  );

  const stopLoop = useCallback(
    async (loopId: string): Promise<LoopRecord> => {
      return stopMutation.mutateAsync(loopId);
    },
    [stopMutation],
  );

  return {
    updateLoop,
    deleteLoop,
    deleteTemplate,
    stopLoop,
    isUpdating: updateMutation.isPending,
    isDeleting: deleteMutation.isPending,
    isDeletingTemplate: deleteTemplateMutation.isPending,
    isStopping: stopMutation.isPending,
  };
}
