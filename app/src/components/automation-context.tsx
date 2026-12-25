import { useHostLabel } from "@/runtime/host-runtime";
import { recentWorkspaces } from "@/utils/workbench";
import { useMemo, useState } from "react";
import { Text, View, Pressable } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSessionStore } from "@/stores/session-store";
import { nextRuns } from "@/utils/schedule-preview";

export function WorkspaceChoices({
  serverId,
  onChoose,
}: {
  serverId: string;
  onChoose: (path: string) => void;
}) {
  const workspaces = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  const agents = useSessionStore((state) => state.sessions[serverId]?.agents);
  const choices = useMemo(
    () => recentWorkspaces(Array.from(workspaces?.values() ?? []), Array.from(agents?.values() ?? [])),
    [workspaces, agents],
  );
  if (!choices.length) return null;
  return (
    <View style={styles.choices}>
      {choices
        .slice(0, 6)
        .map((workspace) => (
          <Pressable
            key={workspace.id}
            accessibilityRole="button"
            accessibilityLabel={`Use ${workspace.workspaceDirectory}`}
            onPress={() => onChoose(workspace.workspaceDirectory)}
            style={styles.choice}
          >
            <Text style={styles.action} numberOfLines={1}>
              {workspace.projectDisplayName} · {workspace.name}
            </Text>
          </Pressable>
        ))}
    </View>
  );
}

export function SchedulePreview({
  serverId,
  cwd,
  provider,
  timezone,
  expression,
  everyMs,
  maxRuns,
  expiresAt,
}: {
  serverId: string;
  cwd: string;
  provider: string | null;
  timezone: string;
  expression: string | null;
  everyMs?: string;
  maxRuns?: number;
  expiresAt?: string;
}) {
  const hostLabel = useHostLabel(serverId);
  const [expanded, setExpanded] = useState(false);
  const times = useMemo(() => {
    const runs = nextRuns(
      everyMs !== undefined
        ? { type: "every", everyMs: Number(everyMs) }
        : { type: "cron", expression: expression ?? "" },
      new Date(),
      maxRuns,
      expiresAt,
    );
    try {
      const fmt = new Intl.DateTimeFormat(undefined, {
        timeZone: timezone,
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: everyMs ? "2-digit" : undefined,
      });
      return runs.map((run) => fmt.format(run));
    } catch {
      return [];
    }
  }, [everyMs, expression, timezone, maxRuns, expiresAt]);

  return (
    <View style={styles.preview}>
      <Text style={styles.title}>Upcoming runs · {timezone} (estimated)</Text>
      {times.length ? (
        times.map((time, i) => (
          <Text key={i} style={styles.value}>
            {time}
          </Text>
        ))
      ) : (
        <Text style={styles.value}>No upcoming runs. Check the schedule and expiration.</Text>
      )}
      <Text style={styles.value}>
        {hostLabel} · {provider ?? "Select agent"} · {cwd.trim() || "Default directory"}
      </Text>
      <Text style={styles.value}>Provider default permissions. The host may need approval.</Text>
      <Text style={styles.value}>
        {maxRuns ? `Up to ${maxRuns} total runs` : "Repeats until paused"}
        {expiresAt ? ` · Expires ${expiresAt}` : ""}
      </Text>
      {expression ? (
        <Pressable
          testID="schedule-utc"
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.choice}
        >
          <Text style={styles.action}>
            {expanded ? "Hide UTC expression" : "Show UTC expression"}
          </Text>
          {expanded && <Text style={styles.value}>{expression}</Text>}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  choice: { minHeight: 44, justifyContent: "center", maxWidth: "100%", paddingHorizontal: 8 },
  preview: { gap: 6, padding: 14, backgroundColor: theme.colors.surface1, borderRadius: 10 },
  title: { fontSize: 15, fontWeight: "600", color: theme.colors.foreground },
  value: { fontSize: 14, color: theme.colors.foregroundMuted },
  action: { fontSize: 14, fontWeight: "500", color: theme.colors.accent },
}));
