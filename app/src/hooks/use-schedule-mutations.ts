import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ScheduleSummary, ScheduleCadence, ScheduleTarget } from "@server/server/schedule/types";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { scheduleInspectQueryKey } from "./use-schedule-inspect";
import { schedulesQueryKey } from "./use-schedules";

export interface ScheduleMutationsInput {
  serverId: string;
}

export interface UpdateScheduleInput {
  scheduleId: string;
  prompt: string;
  name?: string | null;
  cwd?: string | null;
  cadence: ScheduleCadence;
  target: ScheduleTarget;
}

export interface ScheduleMutationsResult {
  pauseSchedule: (scheduleId: string) => Promise<ScheduleSummary>;
  resumeSchedule: (scheduleId: string) => Promise<ScheduleSummary>;
  deleteSchedule: (scheduleId: string) => Promise<string>;
  updateSchedule: (input: UpdateScheduleInput) => Promise<ScheduleSummary>;
  isPausing: (scheduleId: string) => boolean;
  isResuming: (scheduleId: string) => boolean;
  isDeleting: (scheduleId: string) => boolean;
  isUpdating: (scheduleId: string) => boolean;
}

export function useScheduleMutations({ serverId }: ScheduleMutationsInput): ScheduleMutationsResult {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();

  async function refreshSchedule(id: string) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["tasks", serverId] }),
      queryClient.invalidateQueries({ queryKey: schedulesQueryKey(serverId) }),
      queryClient.invalidateQueries({ queryKey: scheduleInspectQueryKey(serverId, id) }),
    ]);
  }

  const pauseMutation = useMutation({
    networkMode: "always",
    mutationFn: async (scheduleId: string): Promise<ScheduleSummary> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.schedulePause({ id: scheduleId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (!payload.schedule) {
        throw new Error("Schedule not found");
      }
      return payload.schedule;
    },
    onSuccess: (_, id) => refreshSchedule(id),
  });

  const resumeMutation = useMutation({
    networkMode: "always",
    mutationFn: async (scheduleId: string): Promise<ScheduleSummary> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.scheduleResume({ id: scheduleId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (!payload.schedule) {
        throw new Error("Schedule not found");
      }
      return payload.schedule;
    },
    onSuccess: (_, id) => refreshSchedule(id),
  });

  const deleteMutation = useMutation({
    networkMode: "always",
    mutationFn: async (scheduleId: string): Promise<string> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.scheduleDelete({ id: scheduleId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.scheduleId;
    },
    onSuccess: (_, id) => refreshSchedule(id),
  });

  const updateMutation = useMutation({
    networkMode: "always",
    mutationFn: async (input: UpdateScheduleInput): Promise<ScheduleSummary> => {
      if (!client || !connected) {
        throw new Error("Reconnect this host to continue.");
      }
      const payload = await client.scheduleUpdate({
        id: input.scheduleId,
        prompt: input.prompt,
        cadence: input.cadence,
        target: input.target as Parameters<typeof client.scheduleUpdate>[0]["target"],
        ...(input.name ? { name: input.name } : {}),
        ...(input.cwd !== undefined && input.cwd !== null ? { cwd: input.cwd } : {}),
      });
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (!payload.schedule) {
        throw new Error("Schedule not found");
      }
      return payload.schedule;
    },
    onSuccess: (_, input) => refreshSchedule(input.scheduleId),
  });

  const pauseSchedule = useCallback(
    async (scheduleId: string): Promise<ScheduleSummary> => {
      return pauseMutation.mutateAsync(scheduleId);
    },
    [pauseMutation],
  );

  const resumeSchedule = useCallback(
    async (scheduleId: string): Promise<ScheduleSummary> => {
      return resumeMutation.mutateAsync(scheduleId);
    },
    [resumeMutation],
  );

  const deleteSchedule = useCallback(
    async (scheduleId: string): Promise<string> => {
      return deleteMutation.mutateAsync(scheduleId);
    },
    [deleteMutation],
  );

  const updateSchedule = useCallback(
    async (input: UpdateScheduleInput): Promise<ScheduleSummary> => {
      return updateMutation.mutateAsync(input);
    },
    [updateMutation],
  );

  const isPausing = useCallback(
    (scheduleId: string): boolean => {
      return pauseMutation.isPending && pauseMutation.variables === scheduleId;
    },
    [pauseMutation.isPending, pauseMutation.variables],
  );

  const isResuming = useCallback(
    (scheduleId: string): boolean => {
      return resumeMutation.isPending && resumeMutation.variables === scheduleId;
    },
    [resumeMutation.isPending, resumeMutation.variables],
  );

  const isDeleting = useCallback(
    (scheduleId: string): boolean => {
      return deleteMutation.isPending && deleteMutation.variables === scheduleId;
    },
    [deleteMutation.isPending, deleteMutation.variables],
  );

  const isUpdating = useCallback(
    (scheduleId: string): boolean => {
      return updateMutation.isPending && updateMutation.variables?.scheduleId === scheduleId;
    },
    [updateMutation.isPending, updateMutation.variables],
  );

  return {
    pauseSchedule,
    resumeSchedule,
    deleteSchedule,
    updateSchedule,
    isPausing,
    isResuming,
    isDeleting,
    isUpdating,
  };
}
