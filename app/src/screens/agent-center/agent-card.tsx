import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Bot } from "lucide-react-native";
import { getProviderIcon } from "@/components/provider-icons";
import { Button } from "@/components/ui/button";
import { access, rowKey, uptime, type Row } from "./instance";
import type { useOpenAgent } from "./use-agent-center";

const names = new Map([
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["kimi", "Kimi"],
  ["opencode", "OpenCode"],
  ["pi", "Pi"],
]);

export const providerLabel = (key: string) => names.get(key) ?? key;
export const pretty = (value: string) => value.slice(0, 1).toUpperCase() + value.slice(1);

const actions = {
  managed: "Open session",
  terminal: "Open terminal",
  resume: "Resume",
  observe: "View only",
};

function Status({ value }: { value: string }) {
  const {
    theme: { colors },
  } = useUnistyles();
  let color = colors.foregroundMuted;
  if (["running", "busy", "ready"].includes(value)) color = colors.statusSuccess;
  if (["quota", "waiting", "stalled", "loading"].includes(value)) color = colors.statusWarning;
  if (["failed", "error"].includes(value)) color = colors.destructive;
  return (
    <View style={styles.status}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={styles.caption}>{pretty(value)}</Text>
    </View>
  );
}

function Metadata({ item, checkedAt }: { item: Row; checkedAt: number }) {
  const elapsed = uptime(item, checkedAt);
  const pane = item.sessionName && item.paneId ? item.sessionName + " " + item.paneId : undefined;
  const pid = item.pid || item.panePid;
  const stamp = item.startedAt ? Date.parse(item.startedAt) : NaN;
  const time = elapsed
    ? "Up " + elapsed
    : Number.isFinite(stamp) && "Started " + new Date(stamp).toLocaleString();
  const info = [pane, pid && "PID " + pid, time].filter(Boolean).join("  ·  ");
  return (
    <View style={styles.metadata}>
      {item.cwd ? (
        <Text selectable style={styles.path}>
          {item.cwd}
        </Text>
      ) : null}
      {info ? (
        <Text selectable style={styles.meta}>
          {info}
        </Text>
      ) : null}
      {item.nativeId ? (
        <Text selectable style={styles.meta}>
          Native ID · {item.nativeId}
        </Text>
      ) : null}
      {item.detail ? (
        <Text selectable style={styles.detail}>
          {item.detail}
        </Text>
      ) : null}
    </View>
  );
}

export function AgentCard({
  item,
  checkedAt,
  action,
}: {
  item: Row;
  checkedAt: number;
  action: ReturnType<typeof useOpenAgent>;
}) {
  const { theme } = useUnistyles();
  const key = rowKey(item);
  const kind = access(item);
  const provider = providerLabel(item.provider);
  const Icon = names.has(item.provider) ? getProviderIcon(item.provider) : Bot;
  const title = item.title || provider;
  const subtitle = [item.host, title !== provider && provider, item.model]
    .filter(Boolean)
    .join("  ·  ");
  const source =
    item.source === "managed" ? "Solo" : item.source === "tmux" ? "tmux" : pretty(item.source);
  return (
    <View style={styles.card}>
      <View style={styles.inline}>
        <View style={styles.icon}>
          <Icon size={21} color={theme.colors.foreground} />
        </View>
        <View style={styles.titleBlock}>
          <Text style={styles.title} numberOfLines={2}>
            {title}
          </Text>
          <Text style={styles.meta} numberOfLines={2}>
            {subtitle}
          </Text>
        </View>
        <Status value={item.status} />
      </View>
      <Metadata item={item} checkedAt={checkedAt} />
      <View style={styles.footer}>
        <Text style={styles.caption}>{source}</Text>
        {kind === "observe" ? (
          <Text style={styles.meta}>{actions.observe}</Text>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            disabled={!!action.pending}
            onPress={() => void action.open(item)}
          >
            {action.pending === key ? "Opening…" : actions[kind]}
          </Button>
        )}
      </View>
      {action.error?.key === key && <Text style={styles.error}>{action.error.message}</Text>}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  inline: { flexDirection: "row", alignItems: "center", gap: 10 },
  card: {
    padding: 16,
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  titleBlock: { flex: 1, minWidth: 0, gap: 3 },
  title: { fontSize: 16, lineHeight: 21, fontWeight: "600", color: theme.colors.foreground },
  icon: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: theme.colors.surface2,
  },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  caption: { fontSize: 13, color: theme.colors.foreground, fontWeight: "500" },
  meta: { fontSize: 13, lineHeight: 18, color: theme.colors.foregroundMuted },
  metadata: { gap: 4 },
  path: { color: theme.colors.foreground, fontSize: 14, lineHeight: 20 },
  detail: { color: theme.colors.foreground, fontSize: 14, lineHeight: 20, marginTop: 3 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingTop: 10,
  },
  error: { color: theme.colors.destructive, fontSize: 14, lineHeight: 20 },
}));
