import { useDeferredValue, useState } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUnistyles } from "react-native-unistyles";
import { router, useLocalSearchParams } from "expo-router";
import { CalendarClock, ChevronRight, Plus, RefreshCw, Sparkles } from "lucide-react-native";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { ScheduleAssistantPanel } from "@/components/schedule-assistant/schedule-assistant-panel";
import {
  buildHostLoopDetailRoute,
  buildHostScheduleDetailRoute,
  buildHostScheduleCreateRoute,
} from "@/utils/host-routes";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { isNative } from "@/constants/platform";
import { Choices, styles } from "../ideas/idea-ui";
import { formatAt, providerName } from "../ideas/idea-model";
import { useTasks } from "./use-tasks";
import { TaskTimeline } from "./task-timeline";
import { SchedulerPanel } from "./scheduler-panel";
import { TaskDetails } from "./task-details";
import { tabs, visibleTasks, type Tab, type Task } from "./task-model";

const key = (t: Task) => JSON.stringify([t.serverId, t.source, t.id]);
function RunNotice({ task }: { task: Task }) {
  return (
    <>
      {task.manual && <Text style={styles.active}>Additional run</Text>}
      {task.failureCode && <Text style={styles.error}>{task.failureCode}</Text>}
    </>
  );
}

function TaskRow({ item: t, history, open }: { item: Task; history: boolean; open: () => void }) {
  const { theme } = useUnistyles();
  const status = (history && t.lastStatus) || t.status;
  const failed = ["failed", "interrupted", "expired", "stopped"].includes(status);
  const when = history ? t.lastAt : t.status === "paused" ? undefined : t.nextAt || t.lastAt;
  const label = history
    ? "Last run"
    : t.status === "waiting"
      ? "Recheck"
      : t.nextAt
        ? "Next start"
        : "Last run";
  return (
    <Pressable
      accessibilityRole="button"
      onPress={open}
      testID="task-row"
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.inline}>
        <Text style={[styles.heading, styles.fill]} numberOfLines={2}>
          {t.title || "Untitled task"}
        </Text>
        <Text
          style={[styles.status, failed ? styles.error : status === "paused" ? styles.meta : styles.active]}
        >
          {status}
        </Text>
        <ChevronRight size={17} color={theme.colors.foregroundMuted} />
      </View>
      <Text style={styles.label} numberOfLines={1}>
        {[
          t.host,
          providerName(t.provider),
          t.source === "loop" ? "Loop" : t.source === "schedule" ? "Schedule" : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {t.cwd ? (
        <Text style={styles.meta} numberOfLines={1} ellipsizeMode="middle">
          {t.cwd}
        </Text>
      ) : null}
      {when ? (
        <Text style={styles.meta}>
          {label} · {formatAt(when)}
        </Text>
      ) : null}
      <RunNotice task={t} />
      {!history && t.detail ? (
        <Text style={styles.meta} numberOfLines={t.status === "waiting" ? undefined : 3}>
          {t.detail}
        </Text>
      ) : null}
      {t.summary ? (
        <Text style={styles.body} numberOfLines={3}>
          {t.summary}
        </Text>
      ) : null}
    </Pressable>
  );
}

function emptyMessage(
  loading: boolean,
  hosts: number,
  online: number,
  issues: number,
  search: string,
  tab: Tab,
) {
  if (loading) return "Loading tasks…";
  if (!hosts) return "Connect a host";
  if (!online || issues) return "Task list unavailable";
  if (search) return "No matches";
  return {
    all: "No tasks yet",
    active: "Nothing running or waiting",
    scheduled: "No upcoming tasks",
    history: "No runs yet",
  }[tab];
}

export function TasksScreen() {
  const params = useLocalSearchParams<TaskParams>();
  return <TaskList key={JSON.stringify([params.serverId, params.taskId, params.source, params.focusId, params.provider])} params={params} />;
}

type TaskParams = { serverId?: string; taskId?: string; source?: string; focusId?: string; provider?: string };

function focusKey({ serverId, focusId, source }: TaskParams) {
  return serverId && focusId && source ? JSON.stringify([serverId, source, focusId]) : "";
}

function TaskList({ params }: { params: TaskParams }) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState(params.serverId ?? "");
  const { hosts, schedulers, connected, rows, issues, loading, refresh, refreshing } = useTasks(false, filter);
  const [provider, setProvider] = useState(params.provider ?? "");
  const [focus, setFocus] = useState(() => focusKey(params));
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search);
  const [expanded, setExpanded] = useState(() =>
    params.taskId ? JSON.stringify([params.serverId, "idea", params.taskId]) : "",
  );
  const [choose, setChoose] = useState(false);
  const [create, setCreate] = useState("");
  const [assistant, setAssistant] = useState(false);
  const chosen = hosts.find((h) => h.serverId === create);
  const visible = focus ? rows.filter(t => key(t) === focus) : visibleTasks(rows, tab, filter, term, provider);
  const draftHosts = isNative
    ? hosts
        .filter((h) => !filter || h.serverId === filter)
        .map((h) => ({ serverId: h.serverId, serverLabel: h.label }))
    : null;
  const targets = connected.filter((h) => !filter || h.serverId === filter);
  const options = draftHosts ?? targets;
  const hostName = (id: string) => hosts.find((h) => h.serverId === id)?.label ?? "All hosts";
  const detached = hosts.filter((h) => !connected.some((c) => c.serverId === h.serverId));
  function open(t: Task) {
    if (t.source === "loop") router.push(buildHostLoopDetailRoute(t.serverId, t.id));
    else if (t.source === "schedule") router.push(buildHostScheduleDetailRoute(t.serverId, t.id));
    else setExpanded(key(t));
  }
  function add(id: string) {
    setChoose(false);
    if (
      targets.some((t) => t.serverId === id) &&
      !getHostRuntimeStore().getClient(id)?.getLastServerInfoMessage()?.capabilities?.tasks
    ) {
      router.push(buildHostScheduleCreateRoute(id));
      return;
    }
    setCreate(id);
  }
  function emptyState() {
    return (
      <View style={styles.empty}>
        <CalendarClock size={30} color={theme.colors.accent} />
        <Text style={styles.heading}>
          {focus && !loading && targets.length > 0 && !issues.length ? "Task no longer available" :
            emptyMessage(loading, hosts.length, targets.length, issues.length, search || provider, tab)}
        </Text>
        {!hosts.length ? (
          <Button onPress={() => router.navigate("/welcome")}>Connect a host</Button>
        ) : !focus && !provider && !loading && targets.length > 0 && !search && tab === "all" ? (
          <Text style={[styles.meta, styles.center]}>
            Create a task or schedule an existing idea. Choose when it runs and how to verify the result.
          </Text>
        ) : null}
      </View>
    );
  }
  function controls() {
    return (<>
      {hosts.length > 1 || (filter && !hosts.some((h) => h.serverId === filter)) ? (
        <Choices
          name="task-host"
          values={["", ...hosts.map((h) => h.serverId)]}
          label={(id) => (id ? hostName(id) : "All hosts")}
          active={filter}
          onChange={(id) => {
            setFilter(id);
            setProvider("");
            setExpanded("");
          }}
        />
      ) : null}
      {schedulers.filter((h) => !filter || h.serverId === filter).map((host) => (
        <SchedulerPanel key={host.serverId} {...host} />
      ))}
      {provider ? (
        <View style={styles.inline}>
          <Text style={[styles.label, styles.fill]}>Provider · {providerName(provider)}</Text>
          <Button size="sm" variant="ghost" onPress={() => setProvider("")}>Clear filter</Button>
        </View>
      ) : null}
      <View style={styles.tabs}>
        {tabs.map((v) => (
          <Pressable
            key={v}
            testID={"tasks-" + v}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === v }}
            aria-selected={tab === v}
            style={[styles.tab, v === "scheduled" && styles.scheduledTab, tab === v && styles.selected]}
            onPress={() => {
              setTab(v);
              setExpanded("");
            }}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.label, styles.tabLabel, tab === v && styles.active]}
            >
              {v[0].toUpperCase() + v.slice(1)}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.row}>
        <Button variant="secondary" size="sm" testID="ideas-inbox" onPress={ideas}>
          Ideas
        </Button>
        <Button
          variant="ghost"
          size="sm"
          testID="schedule-assistant-button"
          leftIcon={Sparkles}
          disabled={!targets.length}
          onPress={() => setAssistant(true)}
        >
          Describe schedule
        </Button>
      </View>
      {rows.length > 1 || search ? (
        <TextInput
          style={styles.input}
          accessibilityLabel="Search tasks"
          placeholder="Search task, project, agent or host"
          placeholderTextColor={theme.colors.foregroundMuted}
          value={search}
          onChangeText={setSearch}
        />
      ) : null}
    </>);
  }
  const ideas = () => router.replace({ pathname: "/ideas", params: filter ? { serverId: filter } : {} });
  return (
    <View style={styles.screen}>
      <BackHeader
        title="Tasks"
        rightContent={
          <View style={styles.inline}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Refresh tasks"
              hitSlop={10}
              disabled={refreshing}
              onPress={() => void refresh()}
            >
              <RefreshCw size={18} color={theme.colors.foregroundMuted} />
            </Pressable>
            <Button
              testID="task-new"
              size="sm"
              leftIcon={Plus}
              disabled={!options.length}
              onPress={() => (options.length === 1 ? add(options[0].serverId) : setChoose(true))}
            >
              New
            </Button>
          </View>
        }
      />
      <FlatList
        data={visible}
        keyExtractor={key}
        initialNumToRender={8}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
        ListHeaderComponent={
          <View style={styles.listHeader}>
            {focus ? (
              <Button size="sm" variant="secondary" onPress={() => setFocus("")}>Show all tasks on this host</Button>
            ) : controls()}
            {detached
              .filter((h) => !filter || h.serverId === filter)
              .map((h) => (
                <Text key={h.serverId} style={styles.meta}>
                  {h.label} · Reconnecting. Saved results may be out of date.
                </Text>
              ))}
            {issues.map((issue) => (
              <Text key={issue} style={styles.error}>
                {issue}
              </Text>
            ))}
          </View>
        }
        ListEmptyComponent={emptyState()}
        renderItem={({ item }) => (
          <View style={styles.stack}>
            {expanded === key(item) ? (
              <TaskDetails
                id={item.id}
                serverId={item.serverId}
                host={item.host}
                onClose={() => setExpanded("")}
              />
            ) : (
              <TaskRow item={item} history={tab === "history"} open={() => open(item)} />
            )}
            <TaskTimeline task={item} initiallyOpen={!!focus} />
          </View>
        )}
      />
      {chosen && (
        <TaskDetails
          key={create}
          serverId={create}
          host={chosen.label}
          onClose={() => {
            setCreate("");
            setFocus("");
            setProvider("");
            setSearch("");
            setTab("all");
            void refresh();
          }}
        />
      )}
      <AdaptiveModalSheet visible={choose} title="Run on which host?" onClose={() => setChoose(false)}>
        <View style={styles.form}>
          {options.map((h) => (
            <Button key={h.serverId} variant="secondary" onPress={() => add(h.serverId)}>
              {h.serverLabel}
            </Button>
          ))}
        </View>
      </AdaptiveModalSheet>
      {(targets.length > 0 || assistant) && (
        <ScheduleAssistantPanel
          visible={assistant}
          onClose={() => {
            setAssistant(false);
            void refresh();
          }}
          serverId={filter || targets[0]?.serverId || ""}
          availableHosts={targets.map((h) => ({ serverId: h.serverId, label: h.serverLabel }))}
        />
      )}
    </View>
  );
}
