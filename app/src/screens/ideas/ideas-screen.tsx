import { useDeferredValue, useMemo, useLayoutEffect, useRef, useState } from "react";
import { router } from "expo-router";
import { Lightbulb, CalendarClock, Plus, RefreshCw } from "lucide-react-native";
import { Pressable, FlatList, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUnistyles } from "react-native-unistyles";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { useHosts } from "@/runtime/host-runtime";
import { useLastNavigationWorkspaceRouteSelection } from "@/stores/navigation-active-workspace-store";
import {
  formatAt,
  orderedIdeas,
  providerName,
  repeatName,
  scheduled,
  type Idea,
  type IdeasAction,
} from "./idea-model";
import { IdeaEditor, type Editor } from "./idea-editor";
import { Choices, styles } from "./idea-ui";
import { useIsFocused } from "@/hooks/use-is-focused";
import { useIdeas } from "./use-ideas";

function RunHistory({ item }: { item: Idea }) {
  const [open, setOpen] = useState(false);
  if (!item.runs.length) return null;
  const last = item.runs[0];
  return (
    <View style={styles.stack}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.inset}
      >
        <Text style={styles.label}>
          {providerName(last.provider)} · {last.status} · {formatAt(last.startedAt)}
        </Text>
        {!open && (
          <Text numberOfLines={2} style={last.error ? styles.error : styles.meta}>
            {last.error || last.output || "No output yet"}
          </Text>
        )}
        <Text style={styles.active}>
          {open ? "Hide history" : `Run history (${item.runs.length})`}
        </Text>
      </Pressable>
      {open &&
        item.runs.map((run) => (
          <View style={styles.inset} key={run.startedAt}>
            <Text style={styles.label}>
              {providerName(run.provider)} · {run.status}
            </Text>
            <Text style={styles.meta}>
              {formatAt(run.startedAt)}
              {run.finishedAt ? " – " + formatAt(run.finishedAt) : ""}
            </Text>
            {run.error && (
              <Text selectable style={styles.error}>
                {run.error}
              </Text>
            )}
            {run.output && (
              <Text selectable style={styles.body}>
                {run.output}
              </Text>
            )}
          </View>
        ))}
    </View>
  );
}

function statusColor(status?: string) {
  if (!status || status === "paused" || status === "waiting") return styles.meta;
  if (["failed", "expired", "interrupted"].includes(status)) return styles.error;
  return styles.active;
}

function IdeaCard({
  item,
  disabled,
  open,
  save,
}: {
  item: Idea;
  disabled: boolean;
  open: (editor: Editor) => void;
  save: (action: IdeasAction) => void;
}) {
  const { task, id, version } = item;
  const plan = task?.plan;
  const status = task?.status;
  const paused = status === "paused";
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.card}>
      <View style={styles.inline}>
        <Text style={[styles.heading, styles.fill]}>{item.title}</Text>
        <Text style={[styles.status, statusColor(status)]}>{status ?? "Draft"}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
      >
        <Text style={styles.body} selectable={expanded} numberOfLines={expanded ? undefined : 3}>
          {item.prompt}
        </Text>
      </Pressable>
      {plan && task && (
        <View style={styles.stack}>
          <Text style={styles.label}>
            {repeatName(plan.repeat)} · {plan.start}–{plan.end} · {providerName(plan.provider)} &gt;{" "}
            {plan.reserve}%
          </Text>
          {task.nextAt && !paused && task.status !== "running" && (
            <Text style={styles.meta}>
              {task.checkAt ? "Recheck" : "Next start"} ·{" "}
              {formatAt(task.checkAt || task.nextAt, plan.zone)} · {plan.zone}
            </Text>
          )}
          <Text numberOfLines={2} ellipsizeMode="middle" style={styles.meta}>
            {plan.cwd}
          </Text>
          {task.reason && <Text style={styles.meta}>{task.reason}</Text>}
        </View>
      )}
      <RunHistory item={item} />
      {status === "running" ? (
        <Text style={styles.meta}>Editing is available after this run finishes.</Text>
      ) : (
        <View style={styles.row}>
          {scheduled(item) ? (
            <Button
              disabled={disabled}
              size="sm"
              variant="secondary"
              testID={paused ? "idea-resume" : "idea-pause"}
              onPress={() => save({ action: paused ? "resume" : "pause", id, version })}
            >
              {paused ? "Resume" : "Pause"}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={disabled}
              testID="idea-schedule"
              leftIcon={CalendarClock}
              onPress={() => open({ action: "schedule", item })}
            >
              {task ? "Schedule again" : "Schedule"}
            </Button>
          )}
          <Button
            size="sm"
            disabled={disabled}
            variant="secondary"
            testID="idea-edit"
            onPress={() => open({ action: "edit", item })}
          >
            Edit
          </Button>
          {scheduled(item) ? (
            <Button
              disabled={disabled}
              size="sm"
              variant="ghost"
              testID="idea-cancel"
              onPress={() => open({ action: "cancel", item })}
            >
              Cancel schedule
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
      )}
    </View>
  );
}

function Empty({
  tasks,
  search,
  onPress,
}: {
  tasks: boolean;
  search: string;
  onPress: () => void;
}) {
  const { theme } = useUnistyles();
  const Icon = tasks ? CalendarClock : Lightbulb;
  return (
    <View style={styles.empty}>
      <Icon size={34} color={theme.colors.accent} />
      <Text style={styles.heading}>
        {search ? "No matches" : tasks ? "No scheduled tasks" : "Capture your first idea"}
      </Text>
      {!search && (
        <Text style={[styles.meta, styles.center]}>
          {tasks
            ? "Open an idea and choose Schedule to set its project, agent and time."
            : "Save instructions now. Schedule them for Kimi or Codex when you’re ready."}
        </Text>
      )}
      <Button variant="secondary" onPress={onPress}>
        {search ? "Clear search" : tasks ? "View ideas" : "Create idea"}
      </Button>
    </View>
  );
}

export function IdeasScreen({
  initialHost,
  initialTasks,
}: {
  initialHost?: string;
  initialTasks: boolean;
}) {
  const hosts = useHosts();
  const last = useLastNavigationWorkspaceRouteSelection();
  const [fallback] = useState(last?.serverId);
  const host =
    hosts.find((h) => h.serverId === (initialHost ?? fallback)) ??
    (initialHost ? undefined : hosts[0]);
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
      initialTasks={initialTasks}
      hosts={hosts}
      choose={(id) => router.setParams({ serverId: id })}
    />
  );
}

function HostIdeas({
  serverId,
  host,
  initialTasks,
  hosts,
  choose,
}: {
  serverId: string;
  host: string;
  initialTasks: boolean;
  hosts: ReturnType<typeof useHosts>;
  choose: (id: string) => void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const state = useIdeas(serverId, focused);
  const [editor, setEditor] = useState<Editor | null>(null);
  const tasks = initialTasks;
  function setTasks(tab: boolean) {
    router.setParams({ serverId, tab: tab ? "tasks" : "ideas" });
  }
  const [search, setSearch] = useState("");
  const activeEditor = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    activeEditor.current = focused ? editor : null;
    return () => {
      activeEditor.current = null;
    };
  }, [focused, editor]);
  const searchTerm = useDeferredValue(search);
  const visible = useMemo(() => orderedIdeas(state.items, tasks, searchTerm), [state.items, tasks, searchTerm]);
  const taskCount = useMemo(() => state.items.filter((item) => item.task).length, [state.items]);
  function open(next: Editor | null) {
    state.reset();
    setEditor(next);
  }
  async function save(action: IdeasAction) {
    if (!(await state.save(action))) return;
    // A saved draft must never move a different page back to this host.
    if (!editor || activeEditor.current !== editor) return;
    if (action.action === "schedule" || action.action === "create") {
      setTasks(action.action === "schedule");
      setSearch("");
    }
    setEditor((current) => (current === editor ? null : current));
  }
  const create = () => open({ action: "create" });
  function emptyAction() {
    if (search) setSearch("");
    else if (tasks) setTasks(false);
    else create();
  }
  return (
    <View style={styles.screen}>
      <BackHeader
        title="Ideas"
        rightContent={
          <Button
            size="sm"
            leftIcon={Plus}
            testID="idea-new"
            disabled={state.disabled}
            onPress={create}
          >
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
            <View style={styles.tabs}>
              {[false, true].map((tab) => (
                <Pressable
                  key={String(tab)}
                  testID={tab ? "ideas-queue" : "ideas-inbox"}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: tasks === tab }}
                  aria-selected={tasks === tab}
                  style={[styles.tab, tasks === tab && styles.selected]}
                  onPress={() => setTasks(tab)}
                >
                  <Text style={[styles.label, tasks === tab && styles.active]}>
                    {tab
                      ? `Task queue · ${taskCount}`
                      : `Ideas · ${state.items.length}`}
                  </Text>
                </Pressable>
              ))}
            </View>
            {(state.items.length > 1 || search !== "") && (
              <TextInput
                style={styles.input}
                accessibilityLabel="Search ideas"
                value={search}
                onChangeText={setSearch}
                placeholder="Search title or instructions"
                placeholderTextColor={theme.colors.foregroundMuted}
              />
            )}
            {state.reconnecting ? <Text style={styles.meta}>Reconnecting…</Text> :
              state.loading && <Text style={styles.meta}>Loading ideas…</Text>}
            {state.offline && <Button variant="secondary" onPress={() => void state.refresh()}>Retry</Button>}
            {state.issue && <Text style={styles.error}>{state.issue}</Text>}
            {!editor && state.error && <Text style={styles.error}>{state.error}</Text>}
            {!state.issue && !state.loading && !visible.length && (
              <Empty tasks={tasks} search={search} onPress={emptyAction} />
            )}
          </View>
        }
        renderItem={({ item }) => (
          <IdeaCard item={item} disabled={state.disabled} open={open} save={save} />
        )}
      />
      {editor && (
        <IdeaEditor
          editor={editor}
          saving={state.saving}
          conflict={Boolean(
            editor.item &&
              state.items.find((i) => i.id === editor.item?.id)?.version !== editor.item.version,
          )}
          serverId={serverId}
          host={host}
          disabled={state.disabled}
          error={state.error ?? state.issue}
          reconnecting={state.reconnecting}
          retry={state.offline ? state.refresh : undefined}
          close={() => open(null)}
          save={save}
        />
      )}
    </View>
  );
}
