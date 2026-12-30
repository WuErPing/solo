import React, { useState } from "react";
import { router } from "expo-router";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { TmuxAssistModel } from "@server/generated/protocol-schemas";
import type { TmuxAssistant } from "@/hooks/use-tmux-assistant";
import { assistantModelId, useAssistantPreferences } from "@/stores/tmux-assistant";
import { actionTitle, previewTarget } from "@/utils/tmux-action-preview";
import { buildAssistantSettingsRoute } from "@/utils/host-routes";

function Choice({ label, run, selected, disabled, danger, primary }: {
  label: string; run: () => void; selected?: boolean; disabled?: boolean; danger?: boolean; primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
      accessibilityState={{ selected, disabled }} onPress={run}
      style={({ pressed }) => [styles.chip, (selected || primary) && styles.chosen, danger && styles.danger, (pressed || disabled) && styles.dim]}>
      <Text style={[styles.label, (selected || primary || danger) && styles.inverse]}>{label}</Text>
    </Pressable>
  );
}

export function AssistantButton({ ai }: { ai: TmuxAssistant }) {
  if (ai.hidden) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="AI terminal assistant"
      accessibilityHint="Tap to plan, or hold for settings" testID="tmux-ai"
      disabled={!ai.enabled || ai.busy} onLongPress={() => ai.setPanel("options")}
      onPress={() => ai.active ? ai.setPanel("none") : void ai.start()}
      style={({ pressed }) => [styles.trigger, (pressed || ai.busy || !ai.enabled) && styles.dim]}>
      <Text style={styles.spark}>✦ AI</Text>
    </Pressable>
  );
}

interface ModelOptions {
  serverId: string;
  models?: TmuxAssistModel[];
  refresh: () => void;
  loadError?: boolean;
  inline?: boolean;
}

function modelLabel(model: TmuxAssistModel, setup: boolean) {
  if (setup) return "Use " + model.label;
  return model.role === "local" ? "Default · " + model.label : model.label;
}

function ModelChoices({ models, setup, selected, select }: {
  models: TmuxAssistModel[]; setup: boolean; selected: string; select: (id: string) => void;
}) {
  const choices = models.filter((m) => m.role !== "backup");
  const backup = models.find((m) => m.role === "backup");
  return <>
    <View style={styles.row}>
      {choices.map((m) => <Choice key={m.id} label={modelLabel(m, setup)}
        primary={setup && (choices.length === 1 || m.role === "local")} selected={selected === m.id} run={() => select(m.id)} />)}
      {!setup && <Choice label="Local rules only" selected={!selected} run={() => select("")} />}
    </View>
    {backup && <Text style={styles.hint}>Backup · {backup.label} · Ask first</Text>}
  </>;
}

function ModelPicker({ serverId, models, refresh, inline, loadError, onSelect }: ModelOptions & {
  onSelect?: () => void;
}) {
  const { prefs, change } = useAssistantPreferences(serverId);
  const selected = assistantModelId(prefs, models);
  const missing = !!selected && models && !models.some((m) => m.id === selected);
  function select(model: string) {
    change({ model });
    onSelect?.();
  }
  return <View style={styles.stack}>
    {missing ? <Text style={styles.body}>Your saved model is no longer available. Choose another or use local rules.</Text> :
      onSelect && <Text style={styles.body}>Save a model for this host without sending your draft.</Text>}
    {loadError ? <Text style={styles.hint}>Could not load models from this host.</Text> :
      !models ? <Text style={styles.hint}>Loading models…</Text> :
        !models.length ? <Text style={styles.hint}>No models available. Add or enable a model under LLM Providers on this host.</Text> :
          <Text style={styles.hint}>AI may share your request, up to {prefs.lines} output lines, pane IDs, programs, windows and action labels with the provider. Filtering can miss secrets.</Text>}
    <ModelChoices models={models ?? []} setup={!!onSelect} selected={selected} select={select} />
    <View style={styles.row}>
      {inline && <Choice label="Configure providers" run={() => router.push(buildAssistantSettingsRoute(serverId))} />}
      <Choice label="Refresh models" run={refresh} />
      {onSelect && missing && <Choice label="Local rules only" run={() => select("")} />}
    </View>
  </View>;
}

export function Options(props: ModelOptions) {
  const { serverId, inline } = props;
  const { prefs, change } = useAssistantPreferences(serverId);
  return (
    <View style={styles.stack}>
      {!inline && <Choice label={prefs.enabled ? "Enabled" : "Disabled"} selected={prefs.enabled}
        run={() => change({ enabled: !prefs.enabled })} />}
      <Text style={styles.title}>Analysis model</Text>
      <ModelPicker {...props} />
      <Text style={styles.title}>Keyboard send</Text>
      <View style={styles.row}>
        {(["direct", "assist", "auto"] as const).map((mode) => (
          <Choice key={mode} label={{ direct: "Direct", assist: "Assist", auto: "Auto" }[mode]}
            selected={prefs.mode === mode} run={() => change({ mode })} />
        ))}
      </View>
      <Text style={styles.hint}>{prefs.mode === "direct" ? "Enter sends the original text." :
        prefs.mode === "assist" ? "Enter shows a plan before each action." :
          "Enter runs recognized low-risk actions. Other inputs require review."} The arrow always sends directly.</Text>
      <Text style={styles.title}>Context lines</Text>
      <View style={styles.row}>{[10, 25, 50, 100].map((lines) =>
        <Choice key={lines} label={String(lines)} selected={prefs.lines === lines} run={() => change({ lines })} />)}</View>
      <Text style={styles.title}>Maximum steps · one model call per plan</Text>
      <View style={styles.row}>{[1, 3, 5, 8].map((maxSteps) =>
        <Choice key={maxSteps} label={String(maxSteps)} selected={prefs.maxSteps === maxSteps} run={() => change({ maxSteps })} />)}</View>
      <Choice label={prefs.suggestions ? "Suggestions on" : "Suggestions off"} selected={prefs.suggestions}
        run={() => change({ suggestions: !prefs.suggestions })} />
    </View>
  );
}

type PreviewProps = { job: NonNullable<TmuxAssistant["job"]>; source: TmuxAssistant["source"] };

function PlanPreview({ job, source }: PreviewProps) {
  const [expanded, setExpanded] = useState(false);
  const [zh] = useState(() => Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh"));
  const disclosure = zh ? (expanded ? "收起详情" : "查看详情") : (expanded ? "Hide details" : "Show details");
  const destination = previewTarget(job, source, zh);
  const canExpand = !!job.destination || !!job.actions?.length;
  const redundant = job.status === "review" && job.actions?.[job.index]?.kind === "send_text" &&
    job.detail === "Submit this prompt to the foreground agent.";
  return <>
    {(canExpand || !!job.model) && <View style={styles.header}>
      <Text style={[styles.hint, styles.grow]}>{job.model}</Text>
      {canExpand && <Pressable accessibilityRole="button" accessibilityLabel={disclosure} accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)} style={styles.disclosure}>
        <Text style={styles.link}>{disclosure}</Text>
      </Pressable>}
    </View>}
    {!job.actions?.length && job.destination && <View>
      <Text style={styles.title}>{destination.label}</Text>
      {expanded && <Text selectable style={styles.hint}>{destination.details}</Text>}
    </View>}
    {!redundant && <Text selectable style={[styles.body, ["failed", "unknown", "confirm"].includes(job.status) && styles.alert]}>{job.detail}</Text>}
    {job.actions?.map((action, index) => {
      const { label, details } = previewTarget(job, source, zh, index);
      return <View key={index} style={[styles.action, index === job.index && styles.currentAction]}>
        <Text style={index === job.index ? styles.title : styles.hint}>{index + 1}. {actionTitle(action, label, zh)}</Text>
        {action.includeOutput && <Text style={styles.body}>{zh ? "包含命令输出" : "Includes command output"}</Text>}
        {!!action.value && <Text selectable style={styles.body}>{action.value}</Text>}
        {expanded && <Text selectable style={styles.hint}>{details}</Text>}
      </View>;
    })}
  </>;
}

function Step({ ai }: { ai: TmuxAssistant }) {
  const { job, status, review, busy } = ai;
  const [edit, setEdit] = useState<string | null>(null);
  if (!job) return null;
  const action = job.actions?.[job.index];

  const editable = review && ["run_command", "send_text"].includes(action?.kind ?? "");
  return (
    <View style={styles.stack}>
      <PlanPreview job={job} source={ai.source} />
      {editable && edit !== null && <TextInput accessibilityLabel="Edit proposed input" value={edit} onChangeText={setEdit}
        style={styles.edit} autoCapitalize="none" autoCorrect={false} />}
      <View style={styles.row}>
        {ai.openPane && <Choice label="Open pane" run={ai.openPane} disabled={!ai.enabled} />}
        {review && edit === null && <Choice label={status === "confirm" ? "Confirm again" : "Confirm"} selected
          danger={status === "confirm"} run={() => void ai.confirm()} disabled={busy || !ai.enabled} />}
        {editable && (edit === null ? <Choice label="Edit" run={() => setEdit(action?.value ?? "")} /> :
          <Choice label="Review edit" disabled={busy || !edit.trim()} run={() => void ai.edit(edit)} />)}
        {ai.active && <Choice label={review ? "Cancel" : "Take over"} run={() => void ai.cancel()} disabled={ai.pending} />}
      </View>
    </View>
  );
}

function LocalUnavailable({ ai }: { ai: TmuxAssistant }) {
  const backup = ai.data?.models?.find((m) => m.role === "backup");
  return <View style={styles.stack}>
    <Text style={styles.body}>{ai.job?.detail}</Text>
    {backup && ai.hasDraft && ai.model?.role === "local" && <>
      <Text style={styles.hint}>Using the backup sends your current draft, up to {ai.prefs.lines} lines of output and pane details to this provider. Your default stays local.</Text>
      <Choice label={"Use " + backup.label + " once"} disabled={ai.busy || !ai.enabled}
        run={() => void ai.start(undefined, backup.id)} />
    </>}
  </View>;
}

function PanelBody({ ai }: { ai: TmuxAssistant }) {
  const { job, data, panel } = ai;
  const picker = { serverId: ai.serverId, models: data ? data.models ?? [] : undefined, refresh: ai.retry, inline: true };
  if (panel === "none" && ai.status === "model_unavailable") return <LocalUnavailable ai={ai} />;
  if (panel === "none" && ai.needsModel) {
    return <ModelPicker {...picker} onSelect={() => {
      ai.dismiss(job?.id ?? "");
      ai.setPanel("selected");
    }} />;
  }
  if (panel === "selected") {
    return <View style={styles.stack}>
      <Text style={styles.body}>{ai.model?.label ?? "Local rules only"}</Text>
      {ai.hasDraft && <Text style={styles.hint}>Draft kept. Tap ✦ AI to analyze it.</Text>}
    </View>;
  }
  if (panel === "options") return <Options {...picker} />;
  if (panel === "history") return <AssistantHistory ai={ai} />;
  return <Step ai={ai} key={String(job?.id) + "-" + job?.revision} />;
}

function AssistantHistory({ ai }: { ai: TmuxAssistant }) {
  const history = ai.data?.history ?? [];
  return <View style={styles.stack}>
    {history.length ? history.map((line, i) => <Text key={i} style={styles.body}>{line}</Text>) :
      <Text style={styles.hint}>No recent actions for this pane.</Text>}
    {!ai.active && history.length > 0 && <Choice label="Clear history" run={() => void ai.clear()} />}
  </View>;
}

function PanelHeader({ ai }: { ai: TmuxAssistant }) {
  const { panel, setPanel } = ai;
  const setup = panel === "none" && ai.needsModel;
  const status = ai.status === "model_unavailable" ? "Offline" : ai.status;
  const title = panel === "none" ? (setup ? "Choose model" : status || "Assistant") :
    { options: "Settings", history: "History", selected: "Model saved" }[panel];
  return <View style={styles.header}>
    <Text numberOfLines={1} style={[styles.title, styles.grow]} accessibilityLiveRegion="polite">✦ {title}</Text>
    {!setup && panel !== "history" && <Choice label="History" run={() => setPanel("history")} />}
    {panel !== "options" && <Choice label="Settings" run={() => setPanel("options")} />}
    {(panel !== "none" || !ai.active) && <Choice label="Close" run={() => {
      if (panel === "none") ai.dismiss(ai.job?.id ?? "");
      setPanel("none");
    }} />}
  </View>;
}

export function AssistantPanel({ ai }: { ai: TmuxAssistant }) {
  if (ai.hidden) return null;
  const { panel } = ai;
  if (panel === "none" && !ai.visible && !ai.error) {
    if (!ai.suggestion) return null;
    return <View style={styles.row}><Choice label={"✦ " + ai.suggestion} disabled={ai.busy || !ai.enabled}
      run={() => void ai.start(ai.suggestion)} /></View>;
  }
  return (
    <View style={styles.panel} testID="tmux-ai-panel">
      <PanelHeader ai={ai} />
      <ScrollView key={panel} style={styles.scroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {ai.error && <View style={styles.stack}>
          <Text style={styles.alert}>{ai.error}</Text><Choice label="Check status" run={() => void ai.retry()} />
        </View>}
        <PanelBody ai={ai} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: { minWidth: 46, height: 44, borderRadius: 13, backgroundColor: theme.colors.surface2, alignItems: "center", justifyContent: "center" },
  spark: { fontWeight: "700", color: theme.colors.primary, fontSize: 14 },
  panel: { flexShrink: 1, backgroundColor: theme.colors.surface1, padding: 10, gap: 7, borderTopWidth: 1, borderColor: theme.colors.border },
  scroll: { maxHeight: 210, flexGrow: 0 },
  stack: { gap: 8, paddingBottom: 4 },
  grow: { flex: 1 },
  header: { flexDirection: "row", gap: 5, alignItems: "center" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  title: { fontWeight: "600", fontSize: 14, color: theme.colors.foreground },
  body: { color: theme.colors.foreground, lineHeight: 20 },
  hint: { fontSize: 13, color: theme.colors.foregroundMuted, lineHeight: 18 },
  chip: { alignSelf: "flex-start", maxWidth: "100%", paddingHorizontal: 10, minHeight: 36, justifyContent: "center", borderRadius: 10, backgroundColor: theme.colors.surface2 },
  chosen: { backgroundColor: theme.colors.primary },
  danger: { backgroundColor: theme.colors.destructive },
  dim: { opacity: 0.55 },
  label: { fontSize: 13, color: theme.colors.foreground, fontWeight: "500" },
  inverse: { color: theme.colors.background },
  alert: { color: theme.colors.destructive },
  action: { gap: 5, padding: 9 },
  currentAction: { borderRadius: 8, backgroundColor: theme.colors.surface2 },
  disclosure: { minHeight: 36, justifyContent: "center", paddingHorizontal: 8 },
  link: { color: theme.colors.primary, fontSize: 13, fontWeight: "600" },
  edit: { backgroundColor: theme.colors.surface0, color: theme.colors.foreground, padding: 12, borderWidth: 1, borderRadius: 8, borderColor: theme.colors.border },
}));
