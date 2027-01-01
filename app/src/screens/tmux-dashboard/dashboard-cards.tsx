import React, { useMemo, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import {
  Clock,
  ClipboardCopy,
  Play,
  SquareTerminal,
  Terminal,
  Trash2,
  X,
} from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { AnsiTextContent } from "@/components/ansi-text-renderer";
import { useToast } from "@/contexts/toast-context";
import type { AgentCommandEntry, TmuxAgentOrPane } from "@/hooks/use-tmux-agents";
import { parseAnsi } from "@/utils/ansi-parser";
import { shortenPath } from "@/utils/shorten-path";
import { formatTimeAgo } from "@/utils/time";
import { isAgent, itemName } from "./dashboard-list";

export function PaneCard({
  pane,
  showHost,
  statusRight,
  onOpen,
  onClose,
  closing,
}: {
  pane: TmuxAgentOrPane;
  showHost: boolean;
  statusRight?: string;
  onOpen: (item: TmuxAgentOrPane, xterm: boolean) => void;
  onClose: (item: TmuxAgentOrPane) => void;
  closing: boolean;
}) {
  const { theme } = useUnistyles();
  const agent = isAgent(pane);
  const Icon = agent ? Terminal : SquareTerminal;
  const state = agent && (pane.status === "exited" ? "exited" : pane.activity);
  const { fontScale } = useWindowDimensions();
  // A viewport change starts a new status batch. Keep this pane's last
  // preview until the new batch replies, including an explicit empty reply.
  const [previousStatus, setPreviousStatus] = useState(statusRight);
  if (statusRight !== undefined && statusRight !== previousStatus) setPreviousStatus(statusRight);
  const status = statusRight ?? previousStatus;
  const segments = useMemo(() => {
    if (!status) return [];
    // The daemon already supplies the time separately.
    const title = status.match(/^(".*?")\s+.+$/)?.[1] ?? status;
    return parseAnsi(title);
  }, [status]);
  const name = itemName(pane);

  return (
    <View style={styles.card} testID="tmux-pane-card">
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Open terminal"
        testID="open-tmux-pane"
        onPress={() => onOpen(pane, true)}
        style={({ pressed }) => [styles.content, pressed && styles.pressed]}
      >
        <View style={[styles.row, styles.paneHeading]}>
          <Icon size={17} color={theme.colors.foreground} />
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          {state === "busy" || state === "idle" || state === "exited" ? (
            <View style={styles.state}>
              <View style={[styles.dot, state === "busy" && styles.busy]} />
              <Text style={styles.meta}>{state}</Text>
            </View>
          ) : null}
        </View>
        {showHost && (
          <Text style={styles.meta} numberOfLines={1}>
            {pane.serverLabel}
          </Text>
        )}
        {pane.workingDir ? (
          <Text style={styles.path} numberOfLines={1} ellipsizeMode="middle">
            {shortenPath(pane.workingDir)}
          </Text>
        ) : null}
        <View style={styles.row}>
          <Text style={styles.session} numberOfLines={1} ellipsizeMode="middle">
            {pane.sessionName}
          </Text>
          <Text style={[styles.meta, styles.shrink]} numberOfLines={1} ellipsizeMode="middle">
            W:{pane.windowName} P:{pane.paneId}
          </Text>
        </View>
        {agent && (
          <View style={[styles.preview, !segments.length && styles.blankPreview]}>
            <Text numberOfLines={2} style={{ height: 2 * Math.ceil(16 * fontScale) }}>
              <AnsiTextContent segments={segments} style={styles.statusText} />
            </Text>
          </View>
        )}
        <View style={styles.row}>
          <Text style={[styles.meta, styles.fill]} numberOfLines={1}>
            PID:{pane.panePid}
          </Text>
          {pane.lastContentChange && pane.lastContentChangeAgo ? (
            <>
              <Clock size={12} color={theme.colors.foregroundMuted} />
              {pane.lastContentChangeHHMM ? (
                <Text style={styles.meta}>{pane.lastContentChangeHHMM}</Text>
              ) : null}
              <Text style={styles.meta}>{pane.lastContentChangeAgo}</Text>
            </>
          ) : null}
        </View>
      </Pressable>
      <View style={styles.tools}>
        <Pressable
          testID="open-reader-button"
          accessibilityRole="button"
          accessibilityLabel="Open text reader"
          onPress={() => onOpen(pane, false)}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        >
          <Text style={styles.session}>Aa</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close session"
          testID="close-session"
          disabled={closing}
          accessibilityState={{ disabled: closing }}
          onPress={() => onClose(pane)}
          style={({ pressed }) => [styles.iconButton, closing && styles.dimmed, pressed && styles.pressed]}
        >
          <X size={19} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
}

export function HistoryCard({
  entry,
  onRun,
  onDelete,
  running,
  deleting,
}: {
  entry: AgentCommandEntry;
  onRun: (item: AgentCommandEntry) => void;
  onDelete: (item: AgentCommandEntry) => void;
  running: boolean;
  deleting: boolean;
}) {
  const { theme } = useUnistyles();
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const long = entry.launchCmd.length > 42 || entry.launchCmd.includes("\n");
  const copy = async () => {
    try {
      if (await Clipboard.setStringAsync(entry.launchCmd)) toast.copied("Command");
      else toast.error("Copy failed");
    } catch {
      toast.error("Copy failed");
    }
  };
  const command = (
    <Text numberOfLines={long && !expanded ? 2 : undefined} style={styles.command}>
      {entry.launchCmd}
    </Text>
  );
  return (
    <View style={[styles.card, styles.history]} testID="tmux-history-card">
      <View style={styles.row}>
        <Clock size={16} color={theme.colors.foregroundMuted} />
        <Text style={styles.name} numberOfLines={1}>
          {entry.agentName}
        </Text>
        <Text style={[styles.meta, styles.fill]} numberOfLines={1} ellipsizeMode="middle">
          {entry.serverLabel}
        </Text>
        <Text style={styles.meta}>{formatTimeAgo(new Date(entry.lastSeen))}</Text>
      </View>
      {long ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? "Show less" : "Show full command"}
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          onPress={() => setExpanded((prev) => !prev)}
          style={styles.preview}
        >
          {command}
          <Text style={styles.more}>{expanded ? "Show less" : "Show full command"}</Text>
        </Pressable>
      ) : (
        <View style={styles.preview}>{command}</View>
      )}
      <View style={styles.row}>
        <Pressable
          testID="delete-command"
          accessibilityRole="button"
          accessibilityLabel="Delete command"
          onPress={() => onDelete(entry)}
          disabled={deleting}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        >
          <Trash2 size={17} color={theme.colors.foregroundMuted} />
        </Pressable>
        <View style={styles.fill} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy command"
          testID="copy-command"
          onPress={copy}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <ClipboardCopy size={16} color={theme.colors.foreground} />
          <Text style={styles.label}>Copy</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Run command"
          testID="run-command"
          onPress={() => onRun(entry)}
          disabled={running}
          style={({ pressed }) => [
            styles.action,
            styles.run,
            (pressed || running) && styles.dimmed,
          ]}
        >
          <Play size={15} color={theme.colors.primaryForeground} />
          <Text style={[styles.label, styles.runLabel]}>Run</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: theme.colors.surface0,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  content: { paddingHorizontal: 14, paddingTop: 5, paddingBottom: 12, gap: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 },
  paneHeading: { minHeight: 34, paddingRight: 80 },
  tools: { position: "absolute", right: 3, top: 0, flexDirection: "row" },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  pressed: { backgroundColor: theme.colors.surface2 },
  name: {
    color: theme.colors.foreground,
    fontSize: 16,
    fontWeight: "600",
    flexShrink: 1,
    minWidth: 0,
  },
  path: { color: theme.colors.foreground, fontSize: 14, fontWeight: "500" },
  session: {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface2,
    maxWidth: "62%",
    paddingHorizontal: 6,
    paddingVertical: 2,
    fontSize: 12,
    borderRadius: 5,
    fontWeight: "500",
  },
  state: { flexDirection: "row", alignItems: "center", gap: 5, marginLeft: 2 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.foregroundMuted },
  busy: { backgroundColor: theme.colors.accentBright },
  meta: { color: theme.colors.foregroundMuted, fontSize: 12 },
  fill: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1, minWidth: 0 },
  preview: {
    backgroundColor: theme.colors.surface2,
    borderRadius: 7,
    paddingVertical: 7,
    paddingHorizontal: 9,
    gap: 5,
  },
  blankPreview: { backgroundColor: "transparent" },
  statusText: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 16 },
  history: { padding: 12, gap: 9 },
  more: { color: theme.colors.foreground, fontWeight: "600", fontSize: 12 },
  command: {
    color: theme.colors.foreground,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: "monospace",
  },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: 10,
  },
  label: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
  run: { backgroundColor: theme.colors.primary },
  runLabel: { color: theme.colors.primaryForeground },
  dimmed: { opacity: 0.65 },
}));
