import { create } from "zustand";

interface PermissionTarget {
  serverId: string;
  agentId: string;
  requestId: string;
}

// A notification is a one-shot navigation intent. Never restore it from disk.
export const usePermissionTarget = create<{ target: PermissionTarget | null }>(() => ({
  target: null,
}));
