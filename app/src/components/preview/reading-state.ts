export type ZoomAction = "in" | "out" | "fit" | "actual";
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
