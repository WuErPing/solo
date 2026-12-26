import { expect, it } from "vitest";
import { createOutboxStorage, collectOutboxImages } from "./outbox-storage";

it("keeps another tab's unsent image even before host hydration", async () => {
  const records = new Map<string, string>();
  const storage = {
    getAllKeys: async () => [...records.keys()],
    getItem: async (key: string) => records.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      records.set(key, value);
    },
    removeItem: async (key: string) => {
      records.delete(key);
    },
  };
  const a = createOutboxStorage(storage);
  const b = createOutboxStorage(storage);
  const key = "solo.outbox.v1.host";
  await Promise.all([a.getItem(key), b.getItem(key)]);
  const pending = JSON.stringify([
    [
      "agent",
      [{ id: "one", text: "A", attachments: [{ kind: "image", metadata: { id: "file" } }] }],
    ],
  ]);
  await a.setItem(key, pending);
  await b.setItem(key, JSON.stringify([["agent", [{ id: "two", text: "B", attachments: [] }]]]));
  await b.removeItem(key);
  expect(await createOutboxStorage(storage).getItem(key)).toBe(pending);
  const ids = new Set<string>();
  await collectOutboxImages(storage, ids);
  expect([...ids]).toEqual(["file"]);
  await a.removeItem(key);
  expect(records.size).toBe(0);
});
