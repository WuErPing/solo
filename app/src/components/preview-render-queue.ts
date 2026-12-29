import type { SvgDocument } from "./svg-document";

export type RenderTask =
  | { kind: "math"; tex: string; display: boolean }
  | { kind: "raster"; svg: SvgDocument };

export interface RenderResult {
  widthPx: number;
  heightPx: number;
  xml?: string;
  pngDataUrl?: string;
  baselineShiftPx?: number;
}

type Receive = (result: RenderResult | null) => void;
interface Job {
  id: number;
  task: RenderTask;
  listeners: Set<Receive>;
}

function keyFor(task: RenderTask) {
  if (task.kind === "math") return (task.display ? "block:" : "inline:") + task.tex;
  const { xml, widthPx, heightPx } = task.svg;
  return widthPx + "x" + heightPx + ":" + xml;
}

export class RenderCache {
  private entries = new Map<string, RenderResult>();
  private chars = 0;

  constructor(private limit = 300, private charLimit = 4 * 1024 * 1024) {}

  get(key: string) {
    const item = this.entries.get(key);
    if (item) {
      this.entries.delete(key);
      this.entries.set(key, item);
    }
    return item;
  }

  private size(key: string, value: RenderResult) {
    return key.length + (value.xml?.length ?? 0) + (value.pngDataUrl?.length ?? 0);
  }

  set(key: string, value: RenderResult) {
    const size = this.size(key, value);
    if (size > this.charLimit) return;
    const prev = this.entries.get(key);
    if (prev) {
      this.chars -= this.size(key, prev);
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    this.chars += size;
    while (this.entries.size > this.limit || this.chars > this.charLimit) {
      const first = this.entries.entries().next();
      if (first.done) break;
      this.chars -= this.size(...first.value);
      this.entries.delete(first.value[0]);
    }
  }
}

const geometry = new RenderCache();

// A document owns its queue. Only completed, theme-neutral results are shared.
export class PreviewQueue {
  private jobs = new Map<string, Job>();
  private active?: Job;
  private serial = 0;
  private consecutiveLosses = 0;
  constructor(private cache = geometry) {}

  cached(task: RenderTask) {
    return this.cache.get(keyFor(task));
  }

  subscribe(task: RenderTask, receive: Receive) {
    const key = keyFor(task);
    const hit = this.cache.get(key);
    if (hit) {
      receive(hit);
      return () => {};
    }
    let job = this.jobs.get(key);
    if (!job) {
      job = { id: ++this.serial, task, listeners: new Set() };
      this.jobs.set(key, job);
    }
    const listener: Receive = value => receive(value);
    job.listeners.add(listener);
    return () => {
      job.listeners.delete(listener);
      if (!job.listeners.size && this.active !== job && this.jobs.get(key) === job) {
        this.jobs.delete(key);
      }
    };
  }

  take() {
    if (this.active) return;
    this.active = this.jobs.values().next().value;
    return this.active;
  }

  finish(id: number, value: RenderResult | null) {
    if (this.active?.id !== id) return;
    this.consecutiveLosses = 0;
    this.settle(value);
  }

  private settle(value: RenderResult | null) {
    const job = this.active;
    if (!job) return;
    this.active = undefined;
    const key = keyFor(job.task);
    this.jobs.delete(key);
    if (value) this.cache.set(key, value);
    job.listeners.forEach(receive => receive(value));
  }

  // A wedged task should not discard unrelated queued work. Stop retrying
  // if initialization itself fails or two consecutive workers are lost.
  workerLost(): boolean {
    if (this.active) {
      this.settle(null);
      if (++this.consecutiveLosses < 2 && this.jobs.size > 0) return true;
    }
    this.consecutiveLosses = 0;
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    jobs.forEach(job => job.listeners.forEach(receive => receive(null)));
    return false;
  }
}
