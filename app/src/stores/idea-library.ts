import type { Idea, IdeaPlan, IdeasAction, TaskSummary } from "@server/server/schedule/ideas-schemas";
import equal from "fast-deep-equal/es6";
import type { IdeaStorage } from "./idea-storage";

export type Request = (action: IdeasAction) => Promise<Idea[]>;
type TextFields = Pick<Idea, "title" | "prompt">;
export type IdeaDraft = TextFields & {
  key: string;
  id: string;
  version?: number;
  plan?: IdeaPlan;
};
export interface Change {
  item: Idea;
  deleted?: boolean;
  // Keep the last dispatched value until we know if the host committed it.
  // It can differ from the newest local edit.
  sent?: TextFields;
  conflict?: boolean;
  error?: string;
}
interface LibraryState {
  remote: Idea[];
  advanced: boolean;
  changes: Change[];
  drafts: IdeaDraft[];
  sending?: string;
  issue?: string;
}

function same(a: TextFields, b?: TextFields) {
  return a.title === b?.title && a.prompt === b.prompt;
}

export function isLocalReceipt(local: Idea, host: Idea) {
  return host.id === local.id && host.version === local.version + 1 && same(local, host);
}

function reconcile(change: Change, remote?: Idea): Change[] {
  const { item, deleted, sent } = change;
  if (!remote) {
    if (deleted) return [];
    if (item.version === 0) return [change];
    return [{ ...change, conflict: true }];
  }
  if (!deleted && same(item, remote)) return [];
  if (change.conflict) return [change];
  if (item.version === remote.version) return [change];
  // Only rebase a newer local change on a confirmed, exact acknowledgement.
  if (remote.version === item.version + 1 && same(remote, sent)) {
    return [{ item: { ...remote, title: item.title, prompt: item.prompt }, deleted }];
  }
  return [{ ...change, conflict: true }];
}

function outbound({ item, deleted }: Change): IdeasAction {
  const { id, version, title, prompt } = item;
  if (deleted) return { action: "delete", id, version };
  return version ? { action: "edit", id, version, title, prompt } : { action: "create", id, title, prompt };
}

function localItem(action: IdeasAction, current?: Idea): Idea {
  const updatedAt = new Date().toISOString();
  if (action.action === "create" || action.action === "edit") {
    if (!action.title.trim() || Array.from(action.title.trim()).length > 120)
      throw new Error("Enter a title up to 120 characters.");
    if (!action.prompt.trim() || Array.from(action.prompt).length > 8000)
      throw new Error("Enter instructions up to 8000 characters.");
  }
  if (action.action === "create" && !current) {
    return {
      id: action.id,
      title: action.title.trim(),
      prompt: action.prompt,
      version: 0,
      createdAt: updatedAt,
      updatedAt,
      runs: [],
    };
  }
  if (!current || !("version" in action) || current.version !== action.version)
    throw new Error("This idea changed. Reopen it to review the latest version.");
  if (action.action === "edit")
    return { ...current, title: action.title.trim(), prompt: action.prompt, updatedAt };
  if (action.action === "delete") return current;
  throw new Error("Task actions require a live connection.");
}

// Keep full reports in memory for the open screen. Raw CLI output and
// verification details can include private project data and are not needed to sync.
function cachedItem(item: Idea): Idea {
  return {
    ...item,
    runs: item.runs.map((run) => ({
      ...run,
      output: undefined,
      error: undefined,
      attempts: run.attempts?.map((a) => ({ ...a, feedback: undefined })),
    })),
  };
}

function removeDraft(drafts: IdeaDraft[], key: string) {
  return drafts.filter((d) => d.key !== key);
}

// A draft opened on top of a local edit can outlive that edit's upload.
// Advance its base only when the host returns exactly that local revision.
function advanceDrafts(state: LibraryState, byId: Map<string, Idea>) {
  return state.drafts.map((draft) => {
    const local = state.changes.find((c) => c.item.id === draft.id);
    const host = byId.get(draft.id);
    if (!host || !local || local.deleted || local.conflict || local.item.version !== draft.version)
      return draft;
    if (!isLocalReceipt(local.item, host)) return draft;
    return { ...draft, version: host.version };
  });
}

type HomeSummary = { tasks: TaskSummary[]; pendingCount?: number };

export class IdeaLibrary {
  private storageIssue?: string;
  private loaded?: LibraryState;
  private queued: LibraryState["changes"];
  private listeners = new Set<() => void>();
  private current?: Promise<void>;
  private generation = 0;
  private removed = false;
  private wake = 0;
  private homeCache?: HomeSummary | null;
  private taskCache?: TaskSummary[];
  private visibleItems?: Idea[];

  constructor(
    private host: string,
    private storage: IdeaStorage,
  ) {
    this.queued = storage.read(host, "changes") ?? [];
  }

  hasPending() {
    return (this.loaded?.changes ?? this.queued).some(c => !c.conflict);
  }

  // Home, Tasks and the background worker need no draft or remote state
  // until the user opens Ideas or a local change needs to be replayed.
  private get state(): LibraryState {
    if (!this.loaded) {
      this.loaded = {
        issue: this.storageIssue,
        remote: this.storage.read(this.host, "remote") ?? [],
        changes: this.queued,
        drafts: this.storage.read(this.host, "drafts") ?? [],
        advanced: this.storage.read(this.host, "advanced") ?? false,
      };
      this.queued = [];
    }
    return this.loaded;
  }

  snapshot = () => this.state;
  // Only local saves or an explicit retry wake the sync worker. Typing and
  // network responses must not reset its retry backoff.
  revision = () => this.wake;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(patch: Partial<LibraryState>) {
    this.loaded = { ...this.state, ...patch };
    for (const notify of this.listeners) notify();
  }

  private commit(patch: Partial<Omit<LibraryState, "sending" | "issue">>, wake = false) {
    if (this.removed) throw new Error("Host removed.");
    const persisted = { ...patch };
    if (patch.remote) persisted.remote = patch.remote.map(cachedItem);
    if (patch.changes) persisted.changes = patch.changes.map((c) => ({ ...c, item: cachedItem(c.item) }));
    this.storage.write(this.host, persisted);
    if (patch.remote || patch.changes) this.visibleItems = undefined;
    if (wake) this.wake++;
    this.publish({ ...patch, issue: undefined });
  }

  private safely(fn: () => void) {
    try {
      fn();
    } catch {
      const issue = "Could not save on this device. Check free space and retry.";
      if (this.loaded) this.publish({ issue });
      else this.storageIssue = issue;
    }
  }

  remove() {
    this.removed = true;
    this.storage.remove(this.host);
  }

  tasks() {
    this.safely(() => {
      this.taskCache ??= this.storage.read<TaskSummary[]>(this.host, "tasks");
    });
    return this.taskCache;
  }

  home() {
    this.safely(() => {
      if (this.homeCache === undefined) this.homeCache = this.storage.read<HomeSummary>(this.host, "home") ?? null;
    });
    return this.homeCache ?? undefined;
  }

  saveHome(home: HomeSummary) {
    if (this.removed || equal(this.home(), home)) return;
    this.safely(() => {
      this.storage.write(this.host, { home });
      this.homeCache = home;
    });
  }

  saveTasks(tasks: TaskSummary[]) {
    if (this.removed || (!this.home() && equal(this.taskCache, tasks))) return;
    this.safely(() => {
      // A more recent complete response supersedes any earlier Home summary.
      this.storage.write(this.host, { tasks, home: null });
      this.homeCache = null;
      this.taskCache = tasks;
    });
  }

  draft(value: IdeaDraft) {
    if (this.removed) return;
    this.safely(() => {
      const drafts = [value, ...removeDraft(this.state.drafts, value.key)];
      // The editor owns the input while typing. Publish on close or save,
      // avoiding a list and modal render on every native IME event.
      this.storage.write(this.host, { drafts });
      this.loaded = { ...this.state, drafts };
      if (this.state.issue) this.publish({ issue: undefined });
    });
  }

  discard(key: string) {
    this.safely(() => this.commit({ drafts: removeDraft(this.state.drafts, key) }));
  }

  items() {
    if (this.visibleItems) return this.visibleItems;
    const { remote, changes } = this.state;
    const ids = new Set(changes.map((c) => c.item.id));
    const local = changes.filter((c) => !c.deleted || c.conflict || c.error).map((c) => c.item);
    this.visibleItems = [...local, ...remote.filter((i) => !ids.has(i.id))];
    return this.visibleItems;
  }

  queue(action: IdeasAction, draftKey?: string) {
    if (!("id" in action)) throw new Error("Only idea changes can be saved offline.");
    const { changes, drafts } = this.state;
    const pending = changes.find((c) => c.item.id === action.id);
    if (pending?.conflict || pending?.deleted) throw new Error("Resolve the pending change first.");
    const item = localItem(
      action,
      this.items().find((i) => i.id === action.id),
    );
    const deleted = action.action === "delete";
    const next = changes.filter((c) => c.item.id !== item.id);
    if (!deleted || item.version || pending?.sent) next.unshift({ item, deleted, sent: pending?.sent });
    this.commit({ changes: next, ...(draftKey ? { drafts: removeDraft(drafts, draftKey) } : {}) }, true);
  }

  resolve(id: string, choice: "copy" | "remote" | "retry", newId?: string) {
    this.safely(() => {
      const previous = this.state.changes.find((c) => c.item.id === id);
      if (!previous || this.state.sending === id) return;
      const changes = this.state.changes.filter((c) => c !== previous);
      if (choice === "copy") {
        const { title, prompt } = previous.item;
        changes.unshift({
          item: localItem({ action: "create", id: newId ?? crypto.randomUUID(), title, prompt }),
        });
      }
      if (choice === "retry") changes.unshift({ ...previous, error: undefined });
      this.commit({ changes }, true);
    });
  }

  receive(remote: Idea[], advanced: boolean) {
    const byId = new Map(remote.map((item) => [item.id, item]));
    const changes = this.state.changes.flatMap((c) => reconcile(c, byId.get(c.item.id)));
    const drafts = advanceDrafts(this.state, byId);
    const patch = {
      ...(!equal(remote, this.state.remote) ? { remote } : {}),
      ...(advanced !== this.state.advanced ? { advanced } : {}),
      ...(!equal(changes, this.state.changes) ? { changes } : {}),
      ...(!equal(drafts, this.state.drafts) ? { drafts } : {}),
    };
    if (Object.keys(patch).length) this.commit(patch);
    this.generation++;
  }

  // Ignore an older poll if a mutation or another refresh won the race.
  async refresh(request: Request, advanced: boolean) {
    const generation = this.generation;
    const remote = await request({ action: "list" });
    if (generation === this.generation && !this.current) this.receive(remote, advanced);
    return remote;
  }

  // Every RPC returns the entire inbox. Concurrent operations on other ids
  // may already have advanced it. Only merge this operation's own receipt.
  async submit(action: IdeasAction, request: Request, advanced: boolean) {
    if (!("id" in action) || this.removed) throw new Error("Idea unavailable.");
    const generation = this.generation;
    const reply = await request(action);
    if (generation === this.generation) {
      this.receive(reply, advanced);
    } else {
      const before = this.state.remote.find((i) => i.id === action.id);
      const after = reply.find((i) => i.id === action.id);
      const rest = this.state.remote.filter((i) => i.id !== action.id);
      if (after && (!before || before.version < after.version)) this.receive([after, ...rest], advanced);
      if (!after && action.action === "delete") this.receive(rest, advanced);
    }
    return this.state.remote;
  }

  flush(request: Request, advanced = true) {
    if (this.current) return this.current;
    this.current = this.drain(request, advanced).finally(() => {
      this.current = undefined;
      this.publish({ sending: undefined });
    });
    return this.current;
  }

  private async drain(request: Request, advanced: boolean) {
    const ids = this.state.changes.filter((c) => !c.conflict).map((c) => c.item.id);
    if (!ids.length) return;
    try {
      const generation = this.generation;
      const remote = await request({ action: "list" });
      if (generation !== this.generation) return;
      this.receive(remote, advanced);
      for (const id of ids) await this.push(id, request, advanced);
    } catch (error) {
      if (this.removed) return;
      this.safely(() =>
        this.commit({
          changes: this.state.changes.map((c) =>
            c.conflict
              ? c
              : {
                  ...c,
                  error: error instanceof Error ? error.message : "Could not reach host.",
                },
          ),
        }),
      );
    }
  }

  private async push(id: string, request: Request, advanced: boolean) {
    const change = this.state.changes.find((c) => c.item.id === id);
    if (!change || change.conflict || this.removed) return;
    const { title, prompt } = change.item;
    const sent = change.deleted ? undefined : { title, prompt };
    this.commit({
      changes: this.state.changes.map((c) => (c === change ? { ...c, sent, error: undefined } : c)),
    });
    this.publish({ sending: id });
    try {
      await this.submit(outbound(change), request, advanced);
    } catch (error) {
      this.commit({
        changes: this.state.changes.map((c) =>
          c.item.id !== id
            ? c
            : {
                ...c,
                error: error instanceof Error ? error.message : "Sync failed.",
              },
        ),
      });
    }
  }
}
