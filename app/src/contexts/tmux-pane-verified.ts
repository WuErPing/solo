import { createContext } from "react";
import type { PaneTarget } from "@/stores/tmux-recovery-store";
import type { DaemonClient } from "@server/client/daemon-client";

// A reconnect may create a different client for the same host. Reads and
// writes belong to the connection that actually verified this pane.
export interface PaneConnection {
  target: PaneTarget;
  client: DaemonClient;
  fast: boolean;
  reconnect: () => void;
  markPrivate: (sensitive: boolean) => void;
}

export const VerifiedPane = createContext<PaneConnection | undefined>(undefined);

// Both terminal views can stay mounted while their shared boundary checks
// the pane identity. Only local UI state and cached output are usable then.
export const TmuxPaneVerified = createContext(true);
