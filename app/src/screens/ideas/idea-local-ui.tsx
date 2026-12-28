import { ActivityIndicator, Text, View } from "react-native";
import { CloudOff } from "lucide-react-native";
import { useUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { Change, IdeaDraft, IdeaLibrary } from "@/stores/idea-library";
import type { Editor } from "./idea-editor";
import { customIdeaTitle } from "./idea-model";
import type { IdeasState } from "./use-ideas";
import { styles } from "./idea-ui";

async function discard(book: IdeaLibrary, draft: IdeaDraft) {
  if (
    await confirmDialog({
      title: "Discard local draft?",
      message: draft.title || "This removes the unsaved text and options on this device.",
      confirmLabel: "Discard",
    })
  )
    book.discard(draft.key);
}

function resume(draft: IdeaDraft, state: IdeasState, open: (editor: Editor) => void) {
  if (draft.key === "create" || draft.key === "enqueue") return open({ action: draft.key });
  const item = state.items.find((i) => i.id === draft.id);
  const action = draft.key === "run:" + draft.id ? "run" : draft.plan ? "schedule" : "edit";
  if (item) return open({ action, item });
  // Preserve text from an unfinished edit even if its original was deleted.
  open({
    action,
    item: {
      id: draft.id,
      title: draft.title,
      prompt: draft.prompt,
      version: draft.version ?? 0,
      createdAt: "",
      updatedAt: "",
      runs: [],
    },
  });
}

export function LocalDrafts({ state, open }: { state: IdeasState; open: (editor: Editor) => void }) {
  const book = state.book;
  if (!book) return null;
  const { drafts, changes } = book.snapshot();
  const deleting = changes.filter((c) => c.deleted && !c.error && !c.conflict).length;
  return (
    <>
      {deleting > 0 && <Text style={styles.meta}>Pending deletions · {deleting}</Text>}
      {drafts.map((draft) => (
        <View key={draft.key} style={styles.inset}>
          <Text style={styles.meta}>{draft.plan ? "Task draft · Not queued" : "On this device"}</Text>
          <Text numberOfLines={2} style={styles.label}>
            {draft.title || draft.prompt || "Untitled"}
          </Text>
          <View style={styles.row}>
            <Button
              size="sm"
              variant="secondary"
              testID="resume-idea-draft"
              onPress={() => resume(draft, state, open)}
            >
              Continue editing
            </Button>
            <Button size="sm" variant="ghost" onPress={() => void discard(book, draft)}>
              Discard
            </Button>
          </View>
        </View>
      ))}
    </>
  );
}

function Conflict({ book, change }: { book: IdeaLibrary; change: Change }) {
  const { id } = change.item;
  const remote = book.snapshot().remote.find((i) => i.id === id);
  return (
    <View style={styles.inset}>
      <Text style={styles.error}>
        {change.deleted ? "Deletion paused. Host copy changed." : "Changes conflict"}
      </Text>
      <Text style={styles.label}>{["On this device", customIdeaTitle(change.item)].filter(Boolean).join(" · ")}</Text>
      <Text selectable style={styles.body}>
        {change.item.prompt}
      </Text>
      <Text style={styles.label}>
        {remote ? ["On host", customIdeaTitle(remote)].filter(Boolean).join(" · ") : "Deleted on host"}
      </Text>
      {remote && (
        <Text selectable style={styles.body}>
          {remote.prompt}
        </Text>
      )}
      <View style={styles.row}>
        <Button size="sm" onPress={() => book.resolve(id, "copy")}>
          Save as a new idea
        </Button>
        <Button size="sm" variant="secondary" onPress={() => book.resolve(id, "remote")}>
          {remote ? "Use host version" : "Discard local change"}
        </Button>
      </View>
    </View>
  );
}

export function SyncStatus({ state, change }: { state: IdeasState; change: Change }) {
  const { theme } = useUnistyles();
  const { book } = state;
  if (!book) return null;
  const { id } = change.item;
  if (change.conflict) return <Conflict book={book} change={change} />;
  if (book.snapshot().sending === id)
    return (
      <View style={styles.inline}>
        <ActivityIndicator size="small" />
        <Text style={styles.meta}>Syncing</Text>
      </View>
    );
  if (change.error && state.online)
    return (
      <View style={styles.inset}>
        <Text style={styles.error}>
          {change.deleted ? "Delete failed" : "Sync failed"} · {change.error}
        </Text>
        <View style={styles.row}>
          <Button size="sm" variant="secondary" onPress={() => book.resolve(id, "retry")}>
            Retry sync
          </Button>
          {change.deleted && (
            <Button size="sm" variant="ghost" onPress={() => book.resolve(id, "remote")}>
              Cancel deletion
            </Button>
          )}
        </View>
      </View>
    );
  return (
    <View style={styles.inline}>
      <CloudOff color={theme.colors.foregroundMuted} size={15} />
      <Text style={styles.meta}>{change.deleted ? "Deletion pending" : "Pending sync"}</Text>
    </View>
  );
}
