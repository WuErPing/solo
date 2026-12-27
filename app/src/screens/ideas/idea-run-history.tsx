import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ChevronDown, ChevronUp } from "lucide-react-native";
import { useUnistyles } from "react-native-unistyles";
import type { IdeaRun } from "@server/server/schedule/ideas-schemas";
import { describeRun, formatAt, providerName, type Idea } from "./idea-model";
import { styles } from "./idea-ui";

function RunHeader({ run, info }: { run: IdeaRun; info: ReturnType<typeof describeRun> }) {
  return (
    <View style={styles.stack}>
      <View style={styles.row}>
        <Text style={styles.label}>{providerName(run.provider)}</Text>
        <Text style={info.problem ? styles.error : styles.active}>{info.status}</Text>
      </View>
      <Text style={styles.meta}>
        {formatAt(run.startedAt)}
        {info.duration ? " · " + info.duration : ""}
      </Text>
    </View>
  );
}

function RunDetails({ run, summary }: { run: IdeaRun; summary: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        testID="idea-run-details"
        onPress={() => setExpanded((value) => !value)}
        style={styles.runToggle}
      >
        <Text style={styles.active}>{expanded ? "Hide details" : "Show details"}</Text>
      </Pressable>
      {expanded && (
        <View style={styles.stack}>
          <Text style={styles.meta}>Scheduled · {formatAt(run.scheduledAt)}</Text>
          {run.finishedAt && <Text style={styles.meta}>Finished · {formatAt(run.finishedAt)}</Text>}
          {run.cwd && (
            <Text selectable style={styles.meta}>
              {run.cwd}
            </Text>
          )}
          {run.description && run.instructions && run.description !== run.instructions && (
            <>
              <Text style={styles.label}>Task at launch</Text>
              <Text selectable style={styles.meta}>
                {run.instructions}
              </Text>
            </>
          )}
          {run.error && run.error.trim() !== summary && (
            <Text selectable style={styles.error}>
              {run.error}
            </Text>
          )}
          {run.attempts?.map((a, index) => (
            <View key={index} style={styles.inset}>
              <Text style={styles.label}>
                Attempt {index + 1} · {a.status}
              </Text>
              <Text style={styles.meta}>
                {formatAt(a.startedAt)}
                {a.finishedAt ? " – " + formatAt(a.finishedAt) : ""}
              </Text>
              {a.summary && (
                <Text selectable style={styles.body}>
                  {a.summary}
                </Text>
              )}
              {a.feedback && (
                <Text selectable style={a.status === "passed" ? styles.active : styles.error}>
                  {a.feedback}
                </Text>
              )}
            </View>
          ))}
          {run.output && (
            <>
              <Text style={styles.label}>Agent output</Text>
              <Text selectable style={styles.body}>
                {run.output}
              </Text>
            </>
          )}
        </View>
      )}
    </>
  );
}

function RunEntry({ run }: { run: IdeaRun }) {
  const info = describeRun(run);
  return (
    <View style={styles.inset}>
      <RunHeader run={run} info={info} />
      {info.description ? (
        <>
          <Text style={styles.runLabel}>{run.description ? "What ran" : "Task"}</Text>
          <Text selectable style={styles.body}>
            {info.description}
          </Text>
        </>
      ) : null}
      <Text style={styles.runLabel}>{run.status === "running" ? "Progress" : "Result summary"}</Text>
      <Text selectable style={info.problem ? styles.error : styles.body}>
        {info.summary}
      </Text>
      <RunDetails run={run} summary={info.summary} />
    </View>
  );
}

export function RunHistory({ item }: { item: Idea }) {
  const [open, setOpen] = useState(false);
  const { theme } = useUnistyles();
  const last = item.runs[0];
  if (!last) return null;
  const info = describeRun(last);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View style={styles.stack}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID="idea-run-history"
        onPress={() => setOpen((value) => !value)}
        style={styles.inset}
      >
        <View style={styles.inline}>
          <Text style={[styles.active, styles.fill]}>
            {open ? "Hide history" : `Run history (${item.runs.length})`}
          </Text>
          <Chevron size={18} color={theme.colors.accent} />
        </View>
        {!open && (
          <>
            <RunHeader run={last} info={info} />
            <Text numberOfLines={3} style={info.problem ? styles.error : styles.body}>
              {info.summary}
            </Text>
          </>
        )}
      </Pressable>
      {open && item.runs.map((run) => <RunEntry key={run.startedAt} run={run} />)}
    </View>
  );
}
