import { useCallback, useLayoutEffect, useRef } from "react";

// Only the current screen can commit a response. Cancel on blur, dismissal,
// host change or unmount, even when the transport cannot cancel its RPC.
export function useScreenRequest(active: boolean, scope?: string | null) {
  const pending = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  useLayoutEffect(() => cancel, [active, scope, cancel]);

  const begin = useCallback(() => {
    if (!active || pending.current) return null;
    const request = new AbortController();
    pending.current = request;
    return {
      signal: request.signal,
      finish() {
        if (pending.current === request) pending.current = null;
      },
    };
  }, [active]);

  return { begin, cancel };
}
