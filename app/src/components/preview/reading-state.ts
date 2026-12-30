export type ZoomAction = "in" | "out" | "fit" | "actual";
export type ReaderCommand = ZoomAction
  | { kind: "scale"; value: number }
  | { kind: "styles"; sheets: string[] }
  | { kind: "find"; query: string; step: -1 | 0 | 1 }
  | { kind: "jump"; x: number; y: number };
export type Commands = React.RefObject<((action: ReaderCommand) => void) | null>;

export type Outline = [number, number, number, number][];
export function parseOutline(raw: string): Outline {
  try {
    const boxes = JSON.parse(raw);
    if (!Array.isArray(boxes) || boxes.length > 32) return [];
    return boxes.filter(box => Array.isArray(box) && box.length === 4 &&
      box.every(n => Number.isInteger(n) && n >= 0 && n <= 1000))
      .map(([x,y,w,h]) => [x/1000, y/1000, w/1000, h/1000]);
  } catch { return []; }
}

export function parseViewport(raw: string) {
  try {
    const a = JSON.parse(raw);
    if (!Array.isArray(a) || a.length !== 5 || !a.every(Number.isFinite)) return null;
    const [scale, x, y, width, height] = a;
    if (scale <= 0 || scale > MAX_ZOOM || Math.abs(x) > 1 || Math.abs(y) > 1 ||
        width <= 0 || width > 1 || height <= 0 || height > 1) return null;
    return { scale, x, y, width, height };
  } catch { return null; }
}

export interface Reading {
  x: number;
  y: number;
  zoom: "fit" | number;
  nested: [number[], number, number][];
}

export const MAX_SCROLLERS = 6;
export const MAX_DEPTH = 16;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;

function offset(value: unknown): value is number {
  return typeof value === "number" && Math.abs(value) <= 1e8;
}

// Treat even observer messages as untrusted. Only numbers and "fit" can
// cross back into a new snapshot, never selectors or page-provided strings.
export function parseReading(text: string): Reading | null {
  if (text.length > 2048) return null;
  try {
    const { x, y, zoom, nested } = JSON.parse(text);
    if (!offset(x) || !offset(y)) return null;
    if (zoom !== "fit" && !(offset(zoom) && zoom >= MIN_ZOOM && zoom <= MAX_ZOOM)) return null;
    if (!Array.isArray(nested) || nested.length > MAX_SCROLLERS) return null;
    for (const item of nested) {
      if (!Array.isArray(item) || item.length !== 3 || !offset(item[1]) || !offset(item[2])) return null;
      const path = item[0];
      if (!Array.isArray(path) || !path.length || path.length > MAX_DEPTH ||
          !path.every(i => Number.isInteger(i) && i >= 0 && i < 1e6)) return null;
    }
    return { x, y, zoom, nested };
  } catch {
    return null;
  }
}

export class ReadingHistory {
  private readonly entries = new Map<string, Reading>();

  constructor(private readonly capacity = 40) {}

  serialize() {
    return JSON.stringify([...this.entries]);
  }

  restore(raw: string) {
    if (raw.length > 256_000) return;
    try {
      const entries = JSON.parse(raw);
      if (!Array.isArray(entries)) return;
      for (const row of entries.slice(-this.capacity)) {
        if (!Array.isArray(row) || typeof row[0] !== "string" || row[0].length > 4096 || this.entries.has(row[0])) continue;
        const position = parseReading(JSON.stringify(row[1] ?? null));
        if (position) this.save(row[0], position);
      }
    } catch { /* Ignore damaged or obsolete history. */ }
  }

  read(key: string) {
    const entry = this.entries.get(key);
    if (entry) this.save(key, entry);
    return entry;
  }

  save(key: string, reading: Reading) {
    this.entries.delete(key);
    this.entries.set(key, reading);
    if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
  }
}
