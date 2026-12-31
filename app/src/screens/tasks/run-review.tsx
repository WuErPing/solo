import { useState } from "react";
import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { TaskHistoryEntry } from "@server/server/schedule/ideas-schemas";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useTaskReviews } from "@/stores/task-reviews";
import { Button } from "@/components/ui/button";
import { styles } from "../ideas/idea-ui";
import { requestIdeas } from "../ideas/idea-sync";

type Props = { serverId: string; run: TaskHistoryEntry };

function runKey(run: TaskHistoryEntry) {
  return [run.source, run.taskId, run.id, run.startedAt, run.finishedAt, run.status];
}

function Evidence({ serverId, run }: Props) {
  const client = useHostRuntimeClient(serverId);
  const online = useHostRuntimeIsConnected(serverId);
  const idea = run.source === "idea";
  // History outlives the host's short list of detailed attempts. Only join by exact run.
  const details = useQuery({
    queryKey: ["task-evidence", serverId, ...runKey(run)],
    enabled: idea && online && !!client,
    networkMode: "always",
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      const items = await requestIdeas(serverId, client)({ action: "list" });
      const item = items.find(i => i.id === run.taskId);
      const result = item?.runs.find(r =>
        r.id === run.id && r.startedAt === run.startedAt &&
        r.finishedAt === run.finishedAt && r.status === run.status);
      return result?.attempts ?? [];
    },
  });
  if (idea && !online) return <Text style={styles.meta}>Reconnect to check verification.</Text>;
  if (details.isLoading) return <Text style={styles.meta}>Checking this run…</Text>;
  if (details.error) return (
    <View style={styles.stack}>
      <Text style={styles.error}>Could not load verification.</Text>
      <Button size="sm" variant="ghost" onPress={() => void details.refetch()}>Retry check</Button>
    </View>
  );
  const attempts = details.data;
  const last = attempts?.at(-1);
  if (!last) return <Text style={styles.meta}>No verification result available for this run.</Text>;
  const passed = last.status === "passed" && run.status === "completed";
  return (
    <View style={styles.stack}>
      <Text style={passed ? styles.active : styles.label}>
        {passed ? "Verification passed" : last.status === "rejected" ? "Verification rejected" : "Verification not confirmed"}
      </Text>
      {attempts?.map((a, i) => (
        <View key={i} style={styles.stack}>
          <Text style={styles.label}>Attempt {i + 1} · {a.status}</Text>
          {!!a.feedback && <Text selectable style={styles.body}>{a.feedback}</Text>}
        </View>
      ))}
    </View>
  );
}

export function RunReview({ serverId, run }: Props) {
  const [open, setOpen] = useState(false);
  const key = JSON.stringify(runKey(run));
  const reviewed = useTaskReviews(s => s.marks.some(m => m.host === serverId && m.key === key));
  const toggle = useTaskReviews(s => s.toggle);
  if (!run.id || !run.finishedAt || run.status === "running") return null;
  return (
    <View style={styles.stack}>
      {reviewed && <Text style={styles.meta}>Reviewed on this device</Text>}
      <Button variant="ghost" size="sm" onPress={() => setOpen(!open)}>
        {open ? "Close review" : "Review run"}
      </Button>
      {open && <>
        <Text selectable style={styles.meta}>Run · {run.id}</Text>
        <Evidence run={run} serverId={serverId} />
        <Text style={styles.meta}>This mark is private to this device. The task result stays unchanged.</Text>
        <Button variant="secondary" size="sm" onPress={() => toggle(serverId, key)}>
          {reviewed ? "Undo review" : "Mark reviewed"}
        </Button>
      </>}
    </View>
  );
}
