import { useCallback, useRef } from "react";

// Mutations must be locked before React has a chance to render the disabled button.
export function useExclusiveAction<Args extends unknown[]>(action: (...args: Args) => Promise<void>) {
  const pending = useRef(false);
  return useCallback(async (...args: Args) => {
    if (pending.current) return;
    pending.current = true;
    try {
      await action(...args);
    } finally {
      pending.current = false;
    }
  }, [action]);
}
