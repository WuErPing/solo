import { useDeferredValue, useEffect, useMemo, useLayoutEffect, useRef, useState } from "react";
import { router } from "expo-router";
import { Lightbulb, CalendarClock, Play, Plus, RefreshCw } from "lucide-react-native";
import { Pressable, FlatList, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUnistyles } from "react-native-unistyles";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { useHosts } from "@/runtime/host-runtime";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import {
  customIdeaTitle,
  describeRun,
  formatAt,
  filterIdeas,
  ideaPreview,
  planLabel,
  scheduled,
  type Idea,
  type IdeasAction,
} from "./idea-model";
import { IdeaEditor, type Editor } from "./idea-editor";
import { Choices, styles } from "./idea-ui";
import { useIsFocused } from "@/hooks/use-is-focused";
import { useIdeas, type IdeasState } from "./use-ideas";
import { LocalDrafts, SyncStatus } from "./idea-local-ui";
import { RunHistory } from "./idea-run-history";

function statusColor(status?: string) {
  if (!status || status === "paused" || status === "waiting") return styles.meta;
  if (["failed", "expired", "interrupted"].includes(status)) return styles.error;
  return styles.active;
}

function TaskStatus({ item }: { item: Idea }) {
  const status = item.task?.status;
  const last = item.runs[0];
  if (status === "completed" && last) {
    const report = describeRun(last);
    if (report.problem) return <Text style={[styles.status, styles.error]}>{report.status}</Text>;
  }
  return <Text style={[styles.status, statusColor(status)]}>{status ?? "Draft"}</Text>;
}

function PlanDetails({ task }: { task: NonNullable<Idea["task"]> }) {
  const plan = task.plan;
  return (
    <View style={styles.stack}>
      <Text style={styles.label}>{planLabel(plan)}</Text>
      {task.nextAt && !["paused", "running"].includes(task.status) && (
        <Text style={styles.meta}>
          {task.checkAt ? "Recheck" : "Next start"} · {formatAt(task.checkAt || task.nextAt, plan.zone)} ·{" "}
          {plan.zone}
        </Text>
      )}
      <Text numberOfLines={2} ellipsizeMode="middle" style={styles.meta}>
        {plan.cwd}
      </Text>
      {(plan.check || plan.verifyPrompt) && (
        <Text style={styles.meta} numberOfLines={3}>
          {plan.check ? "Check" : "Review"} · {plan.check || plan.verifyPrompt}
        </Text>
      )}
      {task.reason && <Text style={styles.meta}>{task.reason}</Text>}
    </View>
  );
}

type CardProps = {
  item: Idea;
  state: IdeasState;
  open: (editor: Editor) => void;
  save: (action: IdeasAction) => void;
};

function IdeaActions({ state, item, open, save, pending }: CardProps & { pending: boolean }) {
  const { task, id, version } = item;
  const { advanced, disabled, online } = state;
  const controlsDisabled = disabled || !online || pending;
  const status = task?.status;
  if (status === "running") {
    return advanced ? (
      <Button
        testID="task-stop"
        variant="secondary"
        disabled={controlsDisabled}
        onPress={() => open({ action: "stop", item })}
      >
        Stop run
      </Button>
    ) : (
      <Text style={styles.meta}>Editing is available after this run finishes.</Text>
    );
  }
  const immediate = task?.plan.repeat === "now";
  const active = scheduled(item);
  const paused = status === "paused";
  return (
    <View style={styles.row}>
      {active ? (
        <Button
          disabled={controlsDisabled}
          size="sm"
          variant="secondary"
          testID={paused ? "idea-resume" : "idea-pause"}
          onPress={() => save({ action: paused ? "resume" : "pause", id, version })}
        >
          {paused ? "Resume" : "Pause"}
        </Button>
      ) : (
        <>
          {advanced && (
            <Button
              size="sm"
              disabled={disabled}
              testID="idea-run"
              leftIcon={Play}
              onPress={() => open({ action: "run", item })}
            >
              {item.runs.length ? "Run again" : "Run once"}
            </Button>
          )}
          <Button
            size="sm"
            disabled={disabled}
            variant={advanced ? "secondary" : "default"}
            testID="idea-schedule"
            leftIcon={CalendarClock}
            onPress={() => open({ action: "schedule", item })}
          >
            Schedule
          </Button>
        </>
      )}
      <Button
        size="sm"
        disabled={disabled}
        variant="ghost"
        testID="idea-edit"
        onPress={() => open({ action: "edit", item })}
      >
        Edit
      </Button>
      {advanced && active && !immediate && (
        <Button
          size="sm"
          disabled={disabled}
          variant="secondary"
          testID="task-edit-plan"
          onPress={() => open({ action: "schedule", item })}
        >
          Edit schedule
        </Button>
      )}
      {active ? (
        <Button
          disabled={controlsDisabled}
          size="sm"
          variant="ghost"
          testID="idea-cancel"
          onPress={() => open({ action: "cancel", item })}
        >
          {immediate ? "Cancel task" : "Cancel schedule"}
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={disabled}
          variant="ghost"
          testID="idea-delete"
          onPress={() => open({ action: "delete", item })}
        >
          Delete
        </Button>
      )}
    </View>
  );
}

function IdeaContent({ item }: { item: Idea }) {
  const [expanded, setExpanded] = useState(false);
  const title = customIdeaTitle(item);
  const { lead, body } = expanded ? { lead: "", body: item.prompt } : ideaPreview(item);
  return (
    <Pressable
      testID="idea-content"
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={() => setExpanded(!expanded)}
      style={[styles.fill, styles.stack]}
    >
      {title ? <Text style={styles.heading}>{title}</Text> : null}
      <Text style={styles.body} selectable={expanded} numberOfLines={expanded ? undefined : 3}>
        {lead ? <Text style={styles.heading}>{lead}{"\n"}</Text> : null}
        {body}
      </Text>
    </Pressable>
  );
}

export function IdeaCard(props: CardProps) {
  const { item, state } = props;
  const { task, id } = item;
  const change = state.book?.snapshot().changes.find((c) => c.item.id === id);
  return (
    <View style={styles.card}>
      {!change?.conflict && (
        <View style={styles.cardHeader}>
          <IdeaContent item={item} />
          <TaskStatus item={item} />
        </View>
      )}
      {change && <SyncStatus state={state} change={change} />}
      {task && <PlanDetails task={task} />}
      <RunHistory item={item} serverId={state.serverId} online={state.online} />
      {!change?.conflict && !change?.deleted && <IdeaActions {...props} pending={!!change} />}
    </View>
  );
}

function Empty({ search, onPress }: { search: boolean; onPress: () => void }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.empty}>
      <Lightbulb size={34} color={theme.colors.accent} />
      <Text style={styles.heading}>{search ? "No matches" : "Capture your first idea"}</Text>
      {!search && (
        <Text style={[styles.meta, styles.center]}>
          Save instructions now. Run once for a result or schedule a task for later.
        </Text>
      )}
      <Button variant="secondary" onPress={onPress}>
        {search ? "Clear search" : "Create idea"}
      </Button>
    </View>
  );
}

export function IdeasScreen({ initialHost }: { initialHost?: string }) {
  const hosts = useHosts();
  const last = useLastNavigationWorkspaceRouteSelection();
  const [fallback] = useState(last?.serverId);
  const host =
    hosts.find((h) => h.serverId === (initialHost ?? fallback)) ?? (initialHost ? undefined : hosts[0]);
  if (!host)
    return (
      <View style={styles.screen}>
        <BackHeader title="Ideas" />
        <View style={styles.empty}>
          {hosts.length ? (
            <>
              <Text style={styles.meta}>This host is no longer connected to Solo.</Text>
              <Button onPress={() => router.replace("/ideas")}>Choose a host</Button>
            </>
          ) : (
            <Button onPress={() => router.navigate("/welcome")}>Connect a host</Button>
          )}
        </View>
      </View>
    );
  return (
    <HostIdeas
      key={host.serverId}
      serverId={host.serverId}
      host={host.label}
      hosts={hosts}
      choose={(id) => router.setParams({ serverId: id })}
    />
  );
}

// Only follow a turn just confirmed on this screen. Delayed launches and
// returning from the conversation must never pull the user off another page.
function useFollowAgent(state: IdeasState, focused: boolean, editor: Editor | null) {
  const pending = useRef<{ id: string; version: number; expires: number } | null>(null);
  const visible = useAppVisible();
  const active = focused && !editor;
  const { items, online, serverId } = state;
  useEffect(() => {
    const request = pending.current;
    if (!request) return;
    const item = items.find((i) => i.id === request.id);
    if (!active || !visible || !online || !item || Date.now() > request.expires) {
      pending.current = null;
      return;
    }
    if (item.version <= request.version || item.task?.status === "queued") return;
    const run = item.runs[0];
    if (item.task?.plan.agentSession && item.task.status === "running" && run?.status === "running") {
      if (!run.agentId) return;
      router.push(buildHostAgentDetailRoute(serverId, run.agentId));
    }
    pending.current = null;
  }, [items, active, visible, online, serverId]);
  return (id: string, version: number) => {
    pending.current = { id, version, expires: Date.now() + 15_000 };
  };
}

function HostIdeas({
  serverId,
  host,
  hosts,
  choose,
}: {
  serverId: string;
  host: string;
  hosts: ReturnType<typeof useHosts>;
  choose: (id: string) => void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const state = useIdeas(serverId, focused);
  const [editor, setEditor] = useState<Editor | null>(null);
  const followAgent = useFollowAgent(state, focused, editor);
  const [search, setSearch] = useState("");
  const activeEditor = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    activeEditor.current = focused ? editor : null;
    return () => {
      activeEditor.current = null;
    };
  }, [focused, editor]);
  const searchTerm = useDeferredValue(search);
  const visible = useMemo(() => filterIdeas(state.items, searchTerm), [state.items, searchTerm]);
  function open(next: Editor | null) {
    state.reset();
    setEditor(next);
  }
  async function save(action: IdeasAction, draftKey?: string) {
    if (!(await state.save(action, draftKey))) return;
    // A saved draft must never move a different page back to this host.
    if (!editor || activeEditor.current !== editor) return;
    if (action.action === "create") setSearch("");
    if (action.action === "plan" && action.plan.agentSession) followAgent(action.id, action.version);
    if ((action.action === "schedule" || action.action === "plan") && action.plan.repeat !== "now") {
      router.replace({ pathname: "/tasks", params: { serverId, taskId: action.id } });
    }
    setEditor((current) => (current === editor ? null : current));
  }
  const create = () => open({ action: "create" });
  function emptyAction() {
    if (search) setSearch("");
    else create();
  }
  return (
    <View style={styles.screen}>
      <BackHeader
        title="Ideas"
        rightContent={
          <Button size="sm" leftIcon={Plus} testID="idea-new" disabled={state.disabled} onPress={create}>
            New
          </Button>
        }
      />
      <FlatList
        keyboardShouldPersistTaps="handled"
        data={visible}
        keyExtractor={(item) => item.id}
        initialNumToRender={6}
        windowSize={7}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 30 }]}
        ListHeaderComponent={
          <View style={styles.listHeader}>
            <View style={styles.inline}>
              <View style={styles.fill}>
                {hosts.length > 1 ? (
                  <Choices
                    name="host"
                    active={serverId}
                    onChange={choose}
                    values={hosts.map((h) => h.serverId)}
                    label={(id) => hosts.find((h) => h.serverId === id)?.label ?? "Host"}
                  />
                ) : (
                  <Text style={styles.label}>{host}</Text>
                )}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Refresh ideas"
                disabled={state.saving || state.refreshing || state.loading}
                accessibilityState={{ busy: state.refreshing }}
                hitSlop={10}
                onPress={() => void state.refresh()}
                style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
              >
                <RefreshCw color={theme.colors.foregroundMuted} size={16} />
              </Pressable>
            </View>
            <Button
              variant="secondary"
              size="sm"
              testID="ideas-queue"
              onPress={() => router.replace({ pathname: "/tasks", params: { serverId } })}
            >
              View tasks
            </Button>
            {(state.items.length > 1 || search !== "") && (
              <TextInput
                style={styles.input}
                accessibilityLabel="Search ideas"
                value={search}
                onChangeText={setSearch}
                placeholder="Search ideas"
                placeholderTextColor={theme.colors.foregroundMuted}
              />
            )}
            <LocalDrafts state={state} open={open} />
            {state.book && state.offline ? (
              <Text style={styles.meta}>Offline · Ideas save on this device and sync when connected.</Text>
            ) : state.reconnecting ? (
              <Text style={styles.meta}>Reconnecting…</Text>
            ) : (
              state.loading && <Text style={styles.meta}>Loading ideas…</Text>
            )}
            {state.offline && (
              <Button variant="secondary" onPress={() => void state.refresh()}>
                Retry
              </Button>
            )}
            {state.issue && <Text style={styles.error}>{state.issue}</Text>}
            {!editor && state.error && <Text style={styles.error}>{state.error}</Text>}
            {!state.issue && !state.loading && !visible.length && !state.book?.snapshot().drafts.length && (
              <Empty search={!!search} onPress={emptyAction} />
            )}
          </View>
        }
        renderItem={({ item }) => <IdeaCard state={state} item={item} open={open} save={save} />}
      />
      {editor && (
        <IdeaEditor
          editor={editor}
          state={state}
          serverId={serverId}
          host={host}
          close={() => open(null)}
          save={save}
        />
      )}
    </View>
  );
}
