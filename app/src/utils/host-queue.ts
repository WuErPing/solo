// Limit background fan-out without delaying interactive pane input. Each
// workload has its own queue so a slow quota provider cannot block Home.
export function createHostQueue(limit: number) {
  const waiting = new Set<() => void>();
  let active = 0;
  return function schedule<T>(signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const cancel = () => {
        waiting.delete(start);
        reject(new Error("Host read cancelled"));
      };
      const start = () => {
        waiting.delete(start);
        signal?.removeEventListener("abort", cancel);
        active++;
        void (async () => {
          try { resolve(await read()); } catch (error) { reject(error); }
          finally {
            active--;
            waiting.values().next().value?.();
          }
        })();
      };
      if (signal?.aborted) return cancel();
      if (active < limit) return start();
      waiting.add(start);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  };
}
