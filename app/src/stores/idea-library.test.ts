import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createIdeaStorage } from "./idea-storage";
import { IdeaLibrary, type Request } from "./idea-library";
import type { Idea, IdeasAction } from "@server/server/schedule/ideas-schemas";

const initial: Idea = {
  id: "first",
  version: 1,
  title: "First",
  prompt: "a",
  runs: [],
  createdAt: "",
  updatedAt: "",
};
const create = { action: "create", id: "local", title: "Local", prompt: "  中  文\n" } as const;
const edit = { action: "edit", id: initial.id, version: 1, title: "Edit", prompt: "new" } as const;
function fixture(db = new DatabaseSync(":memory:")) {
  const store = createIdeaStorage({
    execSync: (sql) => db.exec(sql),
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) as { value: string } | undefined,
  });
  return (id = "a") => new IdeaLibrary(id, store);
}
function host() {
  let data = [initial];
  const request = vi.fn<Request>(async (a) => {
    if (a.action === "create") data.push({ ...initial, ...a });
    if (a.action === "edit")
      data = data.map((i) => (i.id === a.id ? { ...i, ...a, version: i.version + 1 } : i));
    if (a.action === "delete") data = data.filter((i) => i.id !== a.id);
    return data.slice();
  });
  return request;
}

describe("Android Ideas offline", () => {
  it("does not read Ideas while reporting a storage failure on Home", () => {
    const reads: string[] = [];
    const book = new IdeaLibrary("a", {
      read(_id, kind) {
        reads.push(kind);
        if (kind !== "changes") throw new Error("unavailable");
        return undefined;
      },
      remove: vi.fn(), write: vi.fn(),
    });
    expect(book.home()).toBeUndefined();
    expect(reads).toEqual(["changes", "home"]);
  });

  it("reads the queue and Home without loading remote Ideas or drafts", () => {
    const reads: string[] = [];
    const book = new IdeaLibrary("a", {
      read(_id, kind) { reads.push(kind); return undefined; },
      remove: vi.fn(), write: vi.fn(),
    });
    expect(book.hasPending()).toBe(false);
    expect(book.home()).toBeUndefined();
    expect(reads).toEqual(["changes", "home"]);
    expect(book.snapshot().drafts).toEqual([]);
    expect(reads).toContain("remote");
  });

  it("remembers resolved Home alerts across offline restarts without replacing Tasks", () => {
    const open = fixture();
    const full = [{ id: "a", source: "idea" as const, title: "Alert", status: "failed", cwd: "/", provider: "kimi" }];
    open().saveTasks(full);
    open().saveHome({ pendingCount: 0, tasks: [] });
    expect(open().home()).toEqual({ pendingCount: 0, tasks: [] });
    expect(open().tasks()).toEqual(full);
    expect(open("b").home()).toBeUndefined();
    open().saveTasks(full);
    expect(open().home()).toBeUndefined();
  });

  it("keeps the draft and rolls back a partial save when the device cannot write", () => {
    const db = new DatabaseSync(":memory:");
    const open = fixture(db);
    const book = open();
    const draft = { key: "create", id: create.id, title: create.title, prompt: create.prompt };
    book.draft(draft);
    db.exec(`CREATE TRIGGER full_disk BEFORE INSERT ON idea_cache_v1
      WHEN NEW.kind='drafts' BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    expect(() => book.queue(create, draft.key)).toThrow("disk full");
    for (const state of [book.snapshot(), open().snapshot()]) {
      expect(state.changes).toEqual([]);
      expect(state.drafts).toEqual([draft]);
    }
    db.close();
  });

  it("does not undo a different task update if an older full-list response arrives late", async () => {
    const book = fixture()();
    const other = { ...initial, id: "other" };
    book.receive([initial, other], true);
    let reply!: (data: Idea[]) => void;
    const request = book.submit(
      { action: "pause", id: other.id, version: 1 },
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
      true,
    );
    book.receive([{ ...initial, version: 2, title: "new title" }, other], true);
    reply([initial, { ...other, version: 2 }]);
    await request;
    expect(book.items().find((i) => i.id === initial.id)?.title).toBe("new title");
    expect(book.items().find((i) => i.id === other.id)?.version).toBe(2);
  });

  it("keeps summaries but does not persist raw output or verification feedback", () => {
    const open = fixture();
    const local = open();
    const run = {
      provider: "codex",
      scheduledAt: "",
      startedAt: "",
      status: "failed",
      output: "raw",
      error: "sensitive",
      summary: "failed test",
      attempts: [{ startedAt: "", status: "failed", feedback: "command error" }],
    };
    local.receive([{ ...initial, runs: [run] }], true);
    expect(local.items()[0].runs[0].output).toBe("raw");
    local.queue(edit);
    const restored = open();
    for (const i of [restored.items()[0], restored.snapshot().remote[0]]) {
      expect(i.runs[0].summary).toBe("failed test");
      expect(i.runs[0].output).toBeUndefined();
      expect(i.runs[0].error).toBeUndefined();
      expect(i.runs[0].attempts?.[0].feedback).toBeUndefined();
    }
  });

  it("does not clear an offline delete on a stale or changed host snapshot", async () => {
    const open = fixture();
    const book = open();
    book.receive([initial], true);
    book.queue({ action: "delete", id: initial.id, version: 1 });
    const other = { ...initial, version: 2, title: "another device" };
    const request = vi.fn<Request>(async () => [other]);
    await book.flush(request);
    expect(request).toHaveBeenCalledOnce();
    expect(open().snapshot().changes[0]).toMatchObject({ conflict: true, deleted: true });
    book.resolve(initial.id, "remote");
    expect(open().items()).toEqual([other]);
  });

  it("ignores a late poll after a successful save and erases only the removed host", async () => {
    const open = fixture();
    const a = open();
    const b = open("b");
    let done!: (items: Idea[]) => void;
    const poll = a.refresh(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
      true,
    );
    a.queue(create);
    b.queue(create);
    await a.flush(host());
    done([]);
    await poll;
    expect(open().items()).toHaveLength(2);
    a.remove();
    expect(open().items()).toHaveLength(0);
    expect(open("b").items()).toHaveLength(1);
  });

  it("survives restart, isolates hosts, collapses edits and only uploads text", async () => {
    const open = fixture();
    const local = open();
    local.receive([initial], true);
    local.queue(create);
    local.queue({ ...edit, version: 0, id: create.id });
    local.queue({ ...edit, version: 0, id: create.id, prompt: create.prompt });
    local.queue(edit);
    expect(open("b").items()).toEqual([]);
    const next = open();
    expect(next.items().map((i) => i.prompt)).toEqual([edit.prompt, create.prompt]);
    const remote = host();
    await next.flush(remote);
    expect(remote.mock.calls.map(([a]) => a.action)).toEqual(["list", "edit", "create"]);
    expect(remote.mock.calls[2][0]).toEqual({ ...create, title: edit.title });
    expect(open().snapshot().changes).toEqual([]);
    expect(open().items()).toHaveLength(2);
    expect(() => next.queue({ action: "resume", id: initial.id, version: 2 })).toThrow();
  });

  it("cancels a new unsent item and preserves a pending deletion until confirmed", async () => {
    const open = fixture();
    const local = open();
    local.receive([initial], true);
    local.queue(create);
    local.queue({ action: "delete", id: create.id, version: 0 });
    local.queue({ action: "delete", id: initial.id, version: 1 });
    expect(open().items()).toEqual([]);
    const remote = host();
    await open().flush(remote);
    expect(remote.mock.calls.map(([a]) => a.action)).toEqual(["list", "delete"]);
    expect(open().snapshot().changes).toEqual([]);
  });

  it("never overwrites a concurrent update or resurrects a removed idea", async () => {
    const open = fixture();
    const book = open();
    book.receive([initial], true);
    book.queue(edit);
    const other = { ...initial, title: "changed elsewhere", version: 2 };
    const request = vi.fn<Request>(async () => [other]);
    await book.flush(request);
    expect(request).toHaveBeenCalledOnce();
    expect(open().snapshot().changes[0].conflict).toBe(true);
    expect(book.items()[0].prompt).toEqual(edit.prompt);
    book.resolve(initial.id, "copy", "copy-id");
    expect(
      open()
        .items()
        .map((i) => i.title),
    ).toEqual(["Edit", other.title]);
    book.queue({ ...edit, version: 2 });
    book.receive([], true);
    book.resolve(initial.id, "remote");
    expect(
      open()
        .items()
        .map((i) => i.id),
    ).toEqual(["copy-id"]);
  });

  it("reconciles a lost create acknowledgement with a later edit on restart", async () => {
    const open = fixture();
    const book = open();
    book.queue(create);
    const remote = host();
    await book.flush(async (a) => {
      const reply = await remote(a);
      if (a.action === "create") {
        book.queue({ ...edit, id: create.id, version: 0 });
        throw new Error("connection dropped");
      }
      return reply;
    });
    const restored = open();
    expect(restored.items()[0].prompt).toBe(edit.prompt);
    await restored.flush(remote);
    expect(remote.mock.calls.map(([a]) => a.action)).toEqual(["list", "create", "list", "edit"]);
    expect(open().snapshot().changes).toHaveLength(0);
  });

  it("keeps a later edit when the user types during a sync, with no duplicate writes", async () => {
    const open = fixture();
    const local = open();
    local.receive([initial], true);
    local.queue(edit);
    const remote = host();
    const send = async (a: IdeasAction) => {
      if (a.action === "edit") local.queue({ ...edit, prompt: "newer" });
      return remote(a);
    };
    await Promise.all([local.flush(send), local.flush(send)]);
    expect(remote.mock.calls.filter(([a]) => a.action === "edit")).toHaveLength(1);
    expect(open().items()[0]).toMatchObject({ prompt: "newer", version: 2 });
    await open().flush(remote);
    expect(open().snapshot().changes).toHaveLength(0);
  });

  it("restores editor text, schedule drafts and task snapshots without executing them", async () => {
    const open = fixture();
    const book = open();
    const draft = { key: "create", id: create.id, title: create.title, prompt: create.prompt };
    book.draft(draft);
    book.draft({ ...draft, key: "enqueue", prompt: "schedule me" });
    book.saveTasks([{ id: "1", title: "old", status: "queued", source: "idea", cwd: "/", provider: "kimi" }]);
    expect(open().snapshot().drafts[0].prompt).toBe("schedule me");
    expect(open().tasks()?.[0].title).toBe("old");
    expect(open("b").tasks()).toBeUndefined();
    open().queue(create, "create");
    const remote = host();
    await open().flush(remote);
    expect(remote.mock.calls.map(([a]) => a.action)).toEqual(["list", "create"]);
    expect(
      open()
        .snapshot()
        .drafts.map((d) => d.key),
    ).toEqual(["enqueue"]);
  });
});
