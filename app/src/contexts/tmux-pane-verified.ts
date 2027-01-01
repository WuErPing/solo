import { createContext } from "react";
import type { PaneTarget } from "@/stores/tmux-recovery-store";

export const VerifiedCaptureTarget = createContext<PaneTarget | undefined>(undefined);

// Both terminal views can stay mounted while their shared boundary checks
// the pane identity. Only local UI state and cached output are usable then.
export const TmuxPaneVerified = createContext(true);
