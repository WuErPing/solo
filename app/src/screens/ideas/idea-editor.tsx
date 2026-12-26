import { useState } from "react";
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
  edit: "Save idea",
  schedule: "Add to queue",
  delete: "Delete idea",
  cancel: "Cancel schedule",
};
function validDraft(title: string, prompt: string) {
  return Boolean(title.trim() && prompt.trim());
}
function initialFields(item?: Idea) {
  return { title: item?.title ?? "", prompt: item?.prompt ?? "", plan: item?.task?.plan };
}
export function IdeaEditor({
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
  const initial = initialFields(item);
  const [draftId] = useState(() => globalThis.crypto.randomUUID());
  const [title, setTitle] = useState(initial.title);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [plan, setPlan] = useState(() => {
    const previous = initial.plan;
    const defaults = newPlan(previous?.zone);
    return previous ? { ...previous, date: defaults.date } : defaults;
  });
  const [warning, setWarning] = useState("");
  const confirm = action === "delete" || action === "cancel";
  function submit() {
    if (action === "create") {
      save({ action, id: draftId, title, prompt });
      return;
    }
    const ref = { id: item.id, version: item.version };
    if (action === "edit") {
      save({ ...ref, action, title, prompt });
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
  const blocked = disabled || (editing && !validDraft(title, prompt));
  return (
    <AdaptiveModalSheet
      visible
      onClose={close}
      title={titles[action]}
      subtitle={
        <Text numberOfLines={2} style={styles.meta}>
          {host}
          {editing ? "" : " · " + title}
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
                value={title}
                placeholder="What do you want to work on?"
                onChange={setTitle}
                maxLength={120}
              />
              <Field
                label="Instructions for the agent"
                testID="idea-prompt"
                value={prompt}
                placeholder="Describe the task and what a good result looks like…"
                onChange={setPrompt}
                multiline
                maxLength={8000}
              />
              <Text style={styles.meta}>
                Saving an idea won’t run it. Choose Schedule when you’re ready.
              </Text>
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
          {conflict ? (
            <View style={styles.stack}>
              <Text style={styles.error}>
                This idea changed on another device. Reopen it to review the latest version.
              </Text>
              {editing && (
                <Button
                  disabled={blocked}
                  onPress={() => save({ action: "create", id: draftId, title, prompt })}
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
