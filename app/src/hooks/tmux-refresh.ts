// Each mounted pane has one latency estimate and one trailing read. Polling
// shares React Query's in-flight request with both activity and key acks.
export class PaneRefresh {
  private rtt = 0;

  record(ms: number) {
    const sample = Math.min(1000, Math.max(1, ms));
    this.rtt = this.rtt ? this.rtt * 0.75 + sample * 0.25 : sample;
  }

  interval(baseline: number, streaming?: boolean) {
    return Math.max(baseline, streaming ? 3000 : Math.round(this.rtt * 2));
  }

  subscribe(read: () => Promise<unknown>, fetching = () => false) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = -Infinity;
    let active = true;
    let busy = false;
    let pending = false;
    let priority = false;
    const run = () => {
      timer = undefined;
      if (!active || busy) return;
      const delay = last + Math.min(500, this.rtt) - Date.now();
      if (!priority && delay > 0) {
        timer = setTimeout(run, delay);
        return;
      }
      pending = fetching();
      priority = pending && priority;
      last = Date.now();
      busy = true;
      const finish = () => {
        busy = false;
        if (pending) run();
      };
      void read().then(finish, finish);
    };
    return {
      push() {
        pending = true;
        if (!timer) run();
      },
      input() {
        pending = priority = true;
        clearTimeout(timer);
        run();
      },
      dispose() {
        active = false;
        clearTimeout(timer);
      },
    };
  }
}
