import type { QueuedMessage } from "./session-store";

type Storage = {
  getAllKeys(): Promise<readonly string[]>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, data: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

type Entry = { agentId: string; position: number; item: QueuedMessage };
const prefix = "solo.outbox.v1.";

async function entries(storage: Storage, scope: string) {
  const keys = (await storage.getAllKeys()).filter((key) => key.startsWith(scope));
  const rows = await Promise.all(
    keys.map(async (key) => {
      const raw = await storage.getItem(key);
      return raw ? { key, raw, entry: JSON.parse(raw) as Entry } : null;
    }),
  );
  return rows.filter((row) => row !== null);
}

// Each tab writes only its own changes. Clearing the last item in one tab
// cannot erase a concurrent submission by another tab on the same host.
export function createOutboxStorage(storage: Storage) {
  let previous = new Map<string, string>();
  async function save(key: string, groups: [string, QueuedMessage[]][]) {
    const next = new Map<string, string>();
    for (const [agentId, items] of groups) {
      items.forEach((item, position) => {
        next.set(
          key + "/" + JSON.stringify([agentId, item.id]),
          JSON.stringify({ agentId, position, item }),
        );
      });
    }
    for (const [id, data] of next) {
      if (previous.get(id) !== data) await storage.setItem(id, data);
    }
    for (const id of previous.keys()) {
      if (!next.has(id)) await storage.removeItem(id);
    }
    previous = next;
  }
  return {
    async getItem(key: string) {
      const rows = await entries(storage, key + "/");
      previous = new Map(rows.map((row) => [row.key, row.raw]));
      const groups = new Map<string, QueuedMessage[]>();
      for (const { entry } of rows.sort((a, b) => a.entry.position - b.entry.position)) {
        const items = groups.get(entry.agentId) ?? [];
        items.push(entry.item);
        groups.set(entry.agentId, items);
      }
      return groups.size ? JSON.stringify([...groups]) : null;
    },
    setItem: (key: string, data: string) => save(key, JSON.parse(data)),
    removeItem: (key: string) => save(key, []),
  };
}

export async function collectOutboxImages(storage: Storage, referenced: Set<string>) {
  for (const { entry } of await entries(storage, prefix)) {
    for (const file of entry.item.attachments) {
      if (file.kind === "image") referenced.add(file.metadata.id);
    }
  }
}
