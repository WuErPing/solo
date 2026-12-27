import { useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { useIsFocused } from "@/hooks/use-is-focused";
import { IdeaEditor, type Editor } from "../ideas/idea-editor";
import { IdeaCard } from "../ideas/ideas-screen";
import { styles } from "../ideas/idea-ui";
import { useIdeas } from "../ideas/use-ideas";

// Only fetch instructions and full run history when one task is expanded.
export function TaskDetails({
  serverId,
  host,
  id,
  onClose,
}: {
  serverId: string;
  host: string;
  id?: string;
  onClose: () => void;
}) {
  const focused = useIsFocused();
  const state = useIdeas(serverId, focused && !!id);
  const [editor, setEditor] = useState<Editor | null>(id ? null : { action: "enqueue" });
  const item = state.items.find((i) => i.id === id);
  function close() {
    if (state.saving) return;
    setEditor(null);
    if (!id) onClose();
  }
  return (
    <View style={styles.stack}>
      {id && (
        <Button size="sm" variant="ghost" onPress={onClose}>
          {host} · Hide details
        </Button>
      )}
      {id && item ? (
        <IdeaCard
          state={state}
          item={item}
          open={(e) => {
            state.reset();
            setEditor(e);
          }}
          save={state.save}
        />
      ) : id ? (
        <Text style={styles.meta}>
          {state.loading
            ? "Loading task…"
            : state.issue ||
              (state.book && !state.online
                ? "Only the summary is saved on this device. Reconnect to load details."
                : "Task no longer available.")}
        </Text>
      ) : null}
      {!editor && (
        <>
          {state.error && <Text style={styles.error}>{state.error}</Text>}
          {item && state.issue && <Text style={styles.error}>{state.issue}</Text>}
        </>
      )}
      {editor && (
        <IdeaEditor
          editor={editor}
          state={state}
          serverId={serverId}
          host={host}
          close={close}
          save={async (action, draftKey) => {
            if (await state.save(action, draftKey)) {
              setEditor(null);
              if (!id || action.action === "delete" || action.action === "cancel") onClose();
            }
          }}
        />
      )}
    </View>
  );
}
