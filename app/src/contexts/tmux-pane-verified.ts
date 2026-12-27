import { createContext } from "react";

// Both terminal views can stay mounted while their shared boundary checks
// the pane identity. Only local UI state and cached output are usable then.
export const TmuxPaneVerified = createContext(true);
