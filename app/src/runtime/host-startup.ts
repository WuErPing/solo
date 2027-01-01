import { createHostQueue } from "@/utils/host-queue";

// Stagger cold probes, but never let three unreachable hosts hold up the
// next one for an entire TCP timeout. Late failures still reach the caller.
export function createStartupQueue() {
  const schedule = createHostQueue(3);
  return (start: () => Promise<void>) => new Promise<void>((resolve, reject) => {
    void schedule(undefined, async () => {
      const probe = start().then(resolve, reject);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const budget = new Promise<void>(release => { timer = setTimeout(release, 250); });
      await Promise.race([probe, budget]);
      clearTimeout(timer);
    }).catch(reject);
  });
}

export function hostStartupOrder<T extends { serverId: string }>(hosts: T[], preferred?: string | null) {
  const index = hosts.findIndex(h => h.serverId === preferred);
  if (index < 1) return hosts;
  return [hosts[index], ...hosts.slice(0, index), ...hosts.slice(index + 1)];
}
