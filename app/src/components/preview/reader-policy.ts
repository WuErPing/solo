export interface SnapshotData {
  html: string;
  revision: string;
  warnings?: string[];
}

// Keep snapshots local to this process, separated by workspace and script
// policy. The cache never writes document content or JS state to disk.
export class SnapshotCache {
  private entries = new Map<string, SnapshotData>();
  private size = 0;
  constructor(private limit = 24 * 1024 * 1024) {}

  read(key: string) {
    const item = this.entries.get(key);
    if (item) {
      this.entries.delete(key);
      this.entries.set(key, item);
    }
    return item;
  }

  private remove(key: string) {
    const old = this.entries.get(key);
    if (old) this.size -= old.html.length * 2;
    this.entries.delete(key);
  }

  save(key: string, page: SnapshotData) {
    this.remove(key);
    const bytes = page.html.length * 2;
    if (bytes > this.limit) return;
    while (this.size + bytes > this.limit || this.entries.size >= 8) {
      this.remove(this.entries.keys().next().value!);
    }
    this.entries.set(key, page);
    this.size += bytes;
  }
}

export function retryDelay(attempt: number) {
  return [400, 1200][attempt] ?? null;
}

// The daemon inlines stylesheets. Only replace their text when *all*
// other markup matches, including stylesheet attributes and order.
function extract(html: string) {
  const styles: string[] = [];
  const skeleton = html.replace(/(<style(?:\s[^>]*)?>)([\s\S]*?)<\/style>/gi, (_, open, css) => {
    styles.push(css);
    return open + "</style>";
  });
  return { skeleton, styles };
}

export function cssPatch(before: string, after: string) {
  if (before.length + after.length > 4_000_000 || !after.includes("<style")) return null;
  const next = extract(after);
  if (!next.styles.length || next.styles.length > 100 || next.styles.join("").length > 300_000) return null;
  return extract(before).skeleton === next.skeleton ? next.styles : null;
}
