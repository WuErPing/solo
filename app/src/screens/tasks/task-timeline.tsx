import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import type { TaskActivity, TaskHistoryEntry } from "@server/server/schedule/ideas-schemas";
import { Button } from "@/components/ui/button";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { formatAt } from "../ideas/idea-model";
import { styles } from "../ideas/idea-ui";
import { TaskActions } from "./scheduler-panel";
import { RunReview } from "./run-review";
import type { Task } from "./task-model";

const clock = (at: string) => new Date(at).toLocaleTimeString();

function Timeline({ activity }: { activity: TaskActivity }) {
  return (
    <View style={styles.stack}>
      {activity.events?.map((event, index) => (
        <Text key={index} style={styles.meta}>{clock(event.at)} · {event.phase}</Text>
      ))}
      {activity.recoveries > 0 && <Text style={styles.label}>Worker restarts · {activity.recoveries}</Text>}
      {!!activity.providerAt && <Text style={styles.meta}>Last provider event · {formatAt(activity.providerAt)}</Text>}
      {!!activity.heartbeatAt && <Text style={styles.meta}>Worker heartbeat · {clock(activity.heartbeatAt)}</Text>}
    </View>
  );
}

function HistoryRow({ run, serverId }: { run: TaskHistoryEntry; serverId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.inset}>
      <Text style={styles.label}>{formatAt(run.startedAt)} · {run.status}</Text>
      {run.failureCode && <Text style={styles.error}>{run.failureCode}</Text>}
      {run.summary ? <Text selectable style={styles.body}>{run.summary}</Text> : null}
      {run.activity && (
        <>
          <Button size="sm" variant="ghost" onPress={() => setOpen(!open)}>
            {open ? "Hide timeline" : "Show timeline"}
          </Button>
          {open && <Timeline activity={run.activity} />}
        </>
      )}
      {run.finishedAt ? <Text style={styles.meta}>Finished · {formatAt(run.finishedAt)}</Text> : null}
      <RunReview serverId={serverId} run={run} />
    </View>
  );
}

export function TaskTimeline({ task, initiallyOpen }: { task: Task; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(Boolean(initiallyOpen));
  const { serverId, source, id, activity } = task;
  const client = useHostRuntimeClient(serverId);
  const supported = client?.getLastServerInfoMessage()?.capabilities?.taskScheduler;
  const history = useInfiniteQuery({
    queryKey: ["task-history", serverId, source, id, task.lastAt, task.lastStatus],
    initialPageParam: 0,
    enabled: !!supported && open,
    networkMode: "always",
    retry: false,
    queryFn: async ({ pageParam }) => {
      if (!client) throw new Error("Reconnect to view history.");
      const result = await client.schedules.ideas({ action: "history", id, source, before: pageParam });
      if (result.error) throw new Error(result.error);
      return result.history ?? [];
    },
    getNextPageParam: (page) => (page.length === 25 ? page[page.length - 1].seq : undefined),
  });
  if (!supported) return null;
  return (
    <View style={styles.stack}>
      {activity && (
        <Text style={activity.warning ? styles.error : styles.meta}>
          {activity.phase}{activity.progressAt ? " · Last progress " + formatAt(activity.progressAt) : ""}
          {activity.warning ? " · " + activity.warning : ""}
        </Text>
      )}
      <Button variant="ghost" size="sm" onPress={() => setOpen(!open)}>
        {open ? "Hide execution history" : "Execution history"}
      </Button>
      {open && (
        <>
          <Text selectable style={styles.meta}>{source + ":" + id}</Text>
          {activity && <Timeline activity={activity} />}
          <TaskActions task={task} />
          {history.data?.pages[0]?.length === 0 && (
            <Text style={styles.meta}>No recorded runs yet.</Text>
          )}
          {history.isLoading && <Text style={styles.meta}>Loading history…</Text>}
          {history.error && <Text style={styles.error}>{history.error.message}</Text>}
          {history.data?.pages.flat().map((run) => <HistoryRow key={run.seq} run={run} serverId={serverId} />)}
          {history.hasNextPage && (
            <Button size="sm" variant="secondary" disabled={history.isFetching} onPress={() => void history.fetchNextPage()}>
              Older runs
            </Button>
          )}
        </>
      )}
    </View>
  );
}
