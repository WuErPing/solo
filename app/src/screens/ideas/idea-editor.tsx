import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useSessionStore } from "@/stores/session-store";
import {
  type Idea,
  type IdeasAction,
  type IdeaPlan,
  newPlan,
  planError,
  providerName,
  repeatName,
  scheduled,
} from "./idea-model";
import { Choices, Field, SavingIdea, styles } from "./idea-ui";

export type Editor =
  | { action: "create"; item?: undefined }
  | { action: "edit" | "schedule" | "cancel" | "delete"; item: Idea };
const titles = {
  create: "New idea",
  edit: "Edit idea",
  schedule: "Schedule task",
  cancel: "Cancel schedule?",
  delete: "Delete idea?",
};

function PlanFields({
  serverId,
  plan,
  change,
}: {
  serverId: string;
  plan: IdeaPlan;
  change: (p: Partial<IdeaPlan>) => void;
}) {
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const projects = Array.from(
    new Set(Array.from(workspaces?.values() ?? [], (w) => w.workspaceDirectory).filter(Boolean)),
  ).slice(0, 6);
  return (
    <>
      <View style={styles.stack}>
        <Field
          label="Project directory"
          testID="idea-cwd"
          value={plan.cwd}
          placeholder="/path/to/project"
          onChange={(cwd) => change({ cwd })}
        />
        {projects.length > 0 && (
          <Choices
            values={projects}
            name="project"
            active={plan.cwd}
            onChange={(cwd) => change({ cwd })}
            label={(path) => path.split("/").slice(-2).join("/")}
          />
        )}
      </View>
      <View style={styles.stack}>
        <Text style={styles.label}>Repeat</Text>
        <Choices
          name="repeat"
          values={["once", "daily", "weekdays", "weekly"]}
          active={plan.repeat}
          label={repeatName}
          onChange={(repeat) => change({ repeat })}
        />
      </View>
      <Field
        label={plan.repeat === "once" ? "Run date" : "First date"}
        testID="idea-date"
        value={plan.date}
        placeholder="YYYY-MM-DD"
        onChange={(date) => change({ date })}
        maxLength={10}
      />
      <View style={styles.stack}>
        <Text style={styles.label}>Start window · {plan.zone}</Text>
        <Choices
          name="window"
          values={["00:00–08:00", "08:00–09:00"]}
          active={plan.start + "–" + plan.end}
          label={(v) => v}
          onChange={(v) => {
            const [start, end] = v.split("–");
            change({ start, end });
          }}
        />
        <View style={styles.inline}>
          <View style={styles.fill}>
            <Field
              label="From"
              value={plan.start}
              onChange={(start) => change({ start })}
              testID="idea-start"
              maxLength={5}
            />
          </View>
          <View style={styles.fill}>
            <Field
              label="Until"
              value={plan.end}
              onChange={(end) => change({ end })}
              testID="idea-end"
              maxLength={5}
            />
          </View>
        </View>
        <Text style={styles.meta}>
          {plan.end < plan.start ? "Ends the next day. " : ""}Starts once in this window. Work may
          finish later. Keep this host awake.
        </Text>
      </View>
      <View style={styles.stack}>
        <Text style={styles.label}>Agent</Text>
        <Choices
          name="provider"
          values={["auto", "kimi", "codex"]}
          active={plan.provider}
          label={providerName}
          onChange={(provider) => change({ provider })}
        />
        <Text style={styles.meta}>
          {plan.provider === "auto" ? "Auto picks Kimi or Codex with the most quota left. " : ""}
          Uses the host’s CLI account and permissions. Make sure Usage tracks the same account.
        </Text>
      </View>
      <View style={styles.stack}>
        <Text style={styles.label}>Minimum remaining before starting</Text>
        <Choices
          name="reserve"
          values={["0", "10", "20", "30", "50"]}
          active={String(plan.reserve)}
          label={(v) => v + "%"}
          onChange={(v) => change({ reserve: Number(v) })}
        />
        <Text style={styles.meta}>
          Waits if Usage is unavailable or any applicable limit has {plan.reserve}% or less left.
          This check cannot cap the cost of a turn.
        </Text>
      </View>
    </>
  );
}

const buttons = {
  create: "Save idea",
  edit: "Save changes",
  schedule: "Add to queue",
  delete: "Delete idea",
  cancel: "Cancel schedule",
};
function editHint(item?: Idea) {
  if (!item) return "Saving an idea won’t run it. Choose Schedule when you’re ready.";
  if (item.task?.status === "paused")
    return "Your task will stay paused. Changes apply after you resume it.";
  if (scheduled(item))
    return "Your next run will use these instructions. The schedule stays the same.";
  return "Saving changes won’t start a run or change past results.";
}

function validDraft(title: string, prompt: string) {
  return Boolean(title.trim() && prompt.trim());
}

function useIdeaDraft(item?: Idea) {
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
  if (retry) return <Button variant="secondary" onPress={retry}>Retry connection</Button>;
  if (reconnecting) return <Text style={styles.meta}>Reconnecting… Your draft is still here.</Text>;
  return null;
}

export function IdeaEditor({
  reconnecting,
  retry,
  editor,
  conflict,
  saving,
  serverId,
  host,
  disabled,
  error,
  close,
  save,
}: {
  editor: Editor;
  reconnecting: boolean;
  retry?: () => void;
  conflict: boolean;
  saving: boolean;
  serverId: string;
  host: string;
  disabled: boolean;
  error?: string;
  close: () => void;
  save: (action: IdeasAction) => void;
}) {
  const { action, item } = editor;
  const [draftId] = useState(() => globalThis.crypto.randomUUID());
  const { draft, valid, change } = useIdeaDraft(item);
  const [plan, setPlan] = useState(() => {
    const previous = item?.task?.plan;
    const defaults = newPlan(previous?.zone);
    return previous ? { ...previous, date: defaults.date } : defaults;
  });
  const [warning, setWarning] = useState("");
  const confirm = action === "delete" || action === "cancel";
  function submit() {
    if (action === "create") {
      save({ action, id: draftId, ...draft.current });
      return;
    }
    const ref = { id: item.id, version: item.version };
    if (action === "edit") {
      save({ ...ref, action, ...draft.current });
      return;
    }
    if (action === "schedule") {
      const invalid = planError(plan);
      if (invalid) {
        setWarning(invalid);
        return;
      }
      save({ ...ref, action, plan: { ...plan, cwd: plan.cwd.trim() } });
      return;
    }
    save({ ...ref, action });
  }
  const editing = action === "create" || action === "edit";
  const blocked = disabled || (editing && !valid);
  return (
    <AdaptiveModalSheet
      visible
      onClose={close}
      title={titles[action]}
      subtitle={
        <Text numberOfLines={2} style={styles.meta}>
          {host}
          {editing ? "" : " · " + item.title}
        </Text>
      }
      snapPoints={[action === "schedule" ? "92%" : confirm ? "45%" : "78%"]}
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
                onChange={(text) => change("title", text)}
                maxLength={120}
              />
              <Field
                label="Instructions for the agent"
                testID="idea-prompt"
                getInitialValue={() => draft.current.prompt}
                placeholder="Describe the task and what a good result looks like…"
                onChange={(text) => change("prompt", text)}
                multiline
                maxLength={8000}
              />
              <Text style={styles.meta}>{editHint(item)}</Text>
            </>
          )}
          {action === "schedule" && (
            <PlanFields
              serverId={serverId}
              plan={plan}
              change={(patch) => {
                setWarning("");
                setPlan((p) => ({ ...p, ...patch }));
              }}
            />
          )}
          {confirm && (
            <Text style={styles.body}>
              {action === "delete"
                ? "This removes the idea and its run history from this host."
                : "Future runs will stop. Your idea and previous results will stay in Ideas."}
            </Text>
          )}
          {warning || error ? <Text style={styles.error}>{warning || error}</Text> : null}
          <ConnectionNotice reconnecting={reconnecting} retry={retry} />
          {conflict ? (
            <View style={styles.stack}>
              <Text style={styles.error}>
                This idea changed on another device. Reopen it to review the latest version.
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
              testID={confirm ? "idea-confirm" : editing ? "idea-save" : "idea-submit"}
            >
              {buttons[action]}
            </Button>
          )}
        </View>
      </SavingIdea.Provider>
    </AdaptiveModalSheet>
  );
}
