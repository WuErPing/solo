import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { PlanFields } from "./task-options";
import type { IdeasState } from "./use-ideas";
import { isLocalReceipt, type IdeaDraft } from "@/stores/idea-library";
import { type Idea, type IdeasAction, newPlan, planError, scheduled } from "./idea-model";
import { Field, SavingIdea, styles } from "./idea-ui";

export type Editor =
  | { action: "create" | "enqueue"; item?: undefined }
  | { action: "edit" | "schedule" | "cancel" | "stop" | "delete"; item: Idea };
const titles = {
  enqueue: "New task",
  stop: "Stop this run?",
  create: "New idea",
  edit: "Edit idea",
  schedule: "Schedule task",
  cancel: "Cancel schedule?",
  delete: "Delete idea?",
};

const buttons = {
  enqueue: "Add to queue",
  stop: "Stop run",
  create: "Save idea",
  edit: "Save changes",
  schedule: "Add to queue",
  delete: "Delete idea",
  cancel: "Cancel schedule",
};
function editHint(item?: Idea) {
  if (!item) return "Saving an idea won’t run it. Choose Schedule when you’re ready.";
  if (item.task?.status === "paused") return "Your task will stay paused. Changes apply after you resume it.";
  if (scheduled(item)) return "Your next run will use these instructions. The schedule stays the same.";
  return "Saving changes won’t start a run or change past results.";
}

function validDraft(title: string, prompt: string) {
  return Boolean(title.trim() && prompt.trim());
}

function useIdeaDraft(item?: Pick<Idea, "title" | "prompt">) {
  // Keep the latest keystroke available to Save without re-rendering the sheet
  // on every input event. A layout change can remount the fields mid-edit.
  const initial = { title: item?.title ?? "", prompt: item?.prompt ?? "" };
  const draft = useRef(initial);
  const [valid, setValid] = useState(() => validDraft(initial.title, initial.prompt));
  function change(field: "title" | "prompt", text: string) {
    draft.current[field] = text;
    setValid(validDraft(draft.current.title, draft.current.prompt));
  }
  return { draft, valid, change };
}

function ConnectionNotice({ reconnecting, retry }: { reconnecting: boolean; retry?: () => void }) {
  if (retry)
    return (
      <Button variant="secondary" onPress={retry}>
        Retry connection
      </Button>
    );
  if (reconnecting) return <Text style={styles.meta}>Reconnecting… Your draft is still here.</Text>;
  return null;
}

function editorState(editor: Editor) {
  const { item, action } = editor;
  const planning = ["enqueue", "schedule"].includes(action);
  const replacing = action === "schedule" && scheduled(item);
  const confirm = ["delete", "cancel", "stop"].includes(action);
  const editing = ["create", "edit", "enqueue"].includes(action);
  return {
    planning,
    replacing,
    confirm,
    editing,
    title: replacing ? "Edit schedule" : titles[action],
    button: replacing ? "Save schedule" : buttons[action],
    snap: planning ? "92%" : confirm ? "45%" : "78%",
    testID: confirm ? "idea-confirm" : editing ? "idea-save" : "idea-submit",
  };
}
const confirmations: Partial<Record<Editor["action"], string>> = {
  stop: "This stops the current run. Existing changes remain and future recurring runs stay scheduled.",
  delete: "This removes the idea and its run history from this host.",
  cancel: "Future runs will stop. Your idea and previous results will stay in Ideas.",
};

type EditorProps = {
  editor: Editor;
  state: IdeasState;
  serverId: string;
  host: string;
  close: () => void;
  save: (action: IdeasAction, draftKey?: string) => void;
};

function useEditorVersion(state: IdeasState, item?: Idea, saved?: IdeaDraft) {
  // The upload may finish after opening the editor but before the first keystroke.
  const [local] = useState(() => state.book?.snapshot().changes.find((c) => c.item === item)?.item);
  const current = state.items.find((i) => i.id === item?.id);
  if (saved?.version !== undefined) return saved.version;
  return local && current && isLocalReceipt(local, current) ? current.version : item?.version;
}

function useEditorFields({ editor, state, close }: EditorProps) {
  const { action, item } = editor;
  const { book, advanced } = state;
  const { planning, replacing } = editorState(editor);
  const key = item ? action + ":" + item.id : action;
  const saved = book?.snapshot().drafts.find((d) => d.key === key);
  const version = useEditorVersion(state, item, saved);
  const [draftId] = useState(() =>
    item ? globalThis.crypto.randomUUID() : (saved?.id ?? globalThis.crypto.randomUUID()),
  );
  const { draft, valid, change } = useIdeaDraft(saved ?? item);
  const [plan, setPlan] = useState(() => {
    if (saved?.plan) return saved.plan;
    const previous = item?.task?.plan;
    const defaults = newPlan(previous?.zone);
    if (!previous) return defaults;
    if (!replacing && advanced && item?.task?.status !== "completed")
      return { ...previous, repeat: "now", date: defaults.date };
    return { ...previous, date: replacing ? previous.date : defaults.date };
  });
  const planRef = useRef(plan);
  function persist() {
    const value: IdeaDraft = {
      key,
      id: item?.id ?? draftId,
      version,
      ...draft.current,
      plan: planning ? planRef.current : undefined,
    };
    book?.draft(value);
  }
  function updatePlan(patch: Partial<typeof plan>) {
    planRef.current = { ...planRef.current, ...patch };
    setPlan(planRef.current);
    persist();
  }
  function updateText(field: "title" | "prompt", text: string) {
    change(field, text);
    persist();
  }
  function keep() {
    persist();
    if (!book?.snapshot().issue) close();
  }
  return { key, version, draftId, draft, valid, plan, updatePlan, updateText, keep };
}

function editorConflict(item: Idea | undefined, version: number | undefined, state: IdeasState) {
  if (!item) return false;
  const current = state.items.find((i) => i.id === item.id);
  return (
    !current ||
    version !== current.version ||
    !!state.book?.snapshot().changes.find((c) => c.item.id === item.id)?.conflict
  );
}

function blockedAction({ editor, state }: EditorProps, valid: boolean) {
  const { action, item } = editor;
  const { planning, editing } = editorState(editor);
  const { book, online, disabled } = state;
  const pending = book?.snapshot().changes.some((c) => c.item.id === item?.id);
  const requiresHost = planning || action === "stop" || action === "cancel";
  return disabled || (editing && !valid) || (requiresHost && (!online || pending));
}

function LocalSave({ state, planning, keep }: { state: IdeasState; planning: boolean; keep: () => void }) {
  const { book, online, saving } = state;
  return (
    <>
      {book && !online ? (
        <Text style={styles.meta}>
          {planning
            ? "Draft only. Reconnect and confirm to schedule this task."
            : "Changes stay on this device until the host reconnects."}
        </Text>
      ) : (
        <ConnectionNotice
          reconnecting={state.reconnecting}
          retry={state.offline ? state.refresh : undefined}
        />
      )}
      {book && planning && (
        <Button variant="secondary" testID="idea-keep-plan" disabled={saving} onPress={keep}>
          Save draft on device
        </Button>
      )}
    </>
  );
}

export function IdeaEditor(props: EditorProps) {
  const { editor, state, serverId, host, close } = props;
  const { action, item } = editor;
  const { advanced, saving, online } = state;
  const { planning, confirm, editing, title, button, snap, testID } = editorState(editor);
  const { entries } = useProvidersSnapshot(serverId, { enabled: online && advanced && planning });
  const { key, version, draftId, draft, valid, plan, updatePlan, updateText, keep } = useEditorFields(props);
  const conflict = editorConflict(item, version, state);
  const error = state.error ?? state.issue;
  const save = (value: IdeasAction) => props.save(value, key);
  const [warning, setWarning] = useState("");
  function submit() {
    if (action === "create") {
      save({ action, id: draftId, ...draft.current });
      return;
    }
    if (action === "enqueue" || action === "schedule") {
      const invalid = planError(plan);
      if (invalid) {
        setWarning(invalid);
        return;
      }
      const value = { ...plan, cwd: plan.cwd.trim(), cron: plan.cron?.trim() };
      if (action === "enqueue") save({ action, id: draftId, ...draft.current, plan: value });
      else if (item)
        save({
          action: advanced ? "plan" : "schedule",
          id: item.id,
          version: version ?? item.version,
          plan: value,
        });
      return;
    }
    if (!item) return;
    const ref = { id: item.id, version: version ?? item.version };
    if (action === "edit") save({ ...ref, action, ...draft.current });
    else save({ ...ref, action });
  }
  const blocked = blockedAction(props, valid);
  return (
    <AdaptiveModalSheet
      visible
      onClose={close}
      title={title}
      subtitle={
        <Text numberOfLines={2} style={styles.meta}>
          {host}
          {editing ? "" : " · " + item?.title}
        </Text>
      }
      snapPoints={[snap]}
    >
      <SavingIdea.Provider value={saving}>
        <View style={styles.form}>
          {editing && (
            <>
              <Field
                label="Title"
                testID="idea-title"
                getInitialValue={() => draft.current.title}
                placeholder="What do you want to work on?"
                onChange={(text) => updateText("title", text)}
                maxLength={120}
              />
              <Field
                label="Instructions for the agent"
                testID="idea-prompt"
                getInitialValue={() => draft.current.prompt}
                placeholder="Describe the task and what a good result looks like…"
                onChange={(text) => updateText("prompt", text)}
                multiline
                maxLength={8000}
              />
              {!planning && <Text style={styles.meta}>{editHint(item)}</Text>}
            </>
          )}
          {planning && (
            <PlanFields
              entries={entries}
              advanced={advanced}
              serverId={serverId}
              plan={plan}
              change={(patch) => {
                setWarning("");
                updatePlan(patch);
              }}
            />
          )}
          {confirm && <Text style={styles.body}>{confirmations[action]}</Text>}
          {warning || error ? <Text style={styles.error}>{warning || error}</Text> : null}
          <LocalSave state={state} planning={planning} keep={keep} />
          {conflict ? (
            <View style={styles.stack}>
              <Text style={styles.error}>
                This idea changed on another device. Review the latest version before saving.
              </Text>
              {editing && (
                <Button
                  disabled={blocked}
                  onPress={() => save({ action: "create", id: draftId, ...draft.current })}
                >
                  Save as a new idea
                </Button>
              )}
            </View>
          ) : (
            <Button
              disabled={blocked}
              onPress={submit}
              variant={confirm ? "destructive" : "default"}
              testID={testID}
            >
              {button}
            </Button>
          )}
        </View>
      </SavingIdea.Provider>
    </AdaptiveModalSheet>
  );
}
