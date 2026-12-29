import { useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { IdeaPlan, IdeasAction, SchedulerSnapshot } from "@server/server/schedule/ideas-schemas";
import { Button } from "@/components/ui/button";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { formatAt, providerName } from "../ideas/idea-model";
import { styles } from "../ideas/idea-ui";
import type { Task } from "./task-model";

type Command = Extract<IdeasAction, { action: "runNow" | "retrySafe" | "dispatch" | "workflow" | "preflight" }>;

function useControl(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const cache = useQueryClient();
  const supported = !!client?.getLastServerInfoMessage()?.capabilities?.taskControl;
  const operation = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async (command: Command) => {
      if (!client || !supported) throw new Error("Reconnect this host to continue.");
      const response = await client.schedules.ideas(command);
      if (response.error) throw new Error(response.error);
      return response;
    },
    onSettled: (_data, _error, command) => {
      if (command.action === "preflight") return;
      for (const name of ["tasks", "ideas", "task-history"]) {
        void cache.invalidateQueries({ queryKey: [name, serverId] });
      }
    },
  });
  return { ...operation, supported };
}

export function Preflight({ serverId, id, source, plan }: {
  serverId: string;
  id?: string;
  source?: string;
  plan?: IdeaPlan;
}) {
  const check = useControl(serverId);
  if (!check.supported) return null;
  return (
    <View style={styles.stack}>
      <Button size="sm" variant="secondary" disabled={check.isPending}
        onPress={() => check.mutate({ action: "preflight", id, source, plan })}>
        {check.isPending ? "Checking…" : "Preflight"}
      </Button>
      {check.error && <Text style={styles.error}>{check.error.message}</Text>}
      {check.data?.checks?.map((line, i) => <Text key={i} style={styles.meta}>{line}</Text>)}
    </View>
  );
}

function RunButton({ serverId, command, label, detail }: {
  serverId: string;
  command: Command;
  label: string;
  detail: string;
}) {
  const [confirm, setConfirm] = useState(false);
  const run = useControl(serverId);
  if (!run.supported) return null;
  return (
    <View style={styles.stack}>
      {confirm ? (
        <>
          <Text style={styles.body}>{detail}</Text>
          <View style={styles.row}>
            <Button size="sm" variant="secondary" disabled={run.isPending} onPress={() => setConfirm(false)}>Cancel</Button>
            <Button size="sm" disabled={run.isPending} onPress={() => {
              setConfirm(false);
              run.mutate(command);
            }}>Confirm run</Button>
          </View>
        </>
      ) : (
        <Button size="sm" variant="secondary" disabled={run.isPending || run.isSuccess}
          onPress={() => setConfirm(true)}>
          {run.isSuccess ? "Queued" : label}
        </Button>
      )}
      {run.error && <Text style={styles.error}>{run.error.message}</Text>}
    </View>
  );
}

export function TaskActions({ task }: { task: Task }) {
  const { serverId, source, id, revision, retrySafe } = task;
  return (
    <View style={styles.stack}>
      <Preflight serverId={serverId} source={source} id={id} />
      {task.runNow && revision && (
        <RunButton
          key={revision}
          serverId={serverId}
          command={{ action: retrySafe ? "retrySafe" : "runNow", id, source, expected: revision }}
          label={retrySafe ? "Retry safely" : "Run now"}
          detail={retrySafe
            ? "The previous run stopped before submission. Queue a new run with the current settings?"
            : "Queue an additional run? This can repeat external changes and use quota. Scheduled starts stay in place."}
        />
      )}
    </View>
  );
}

function Usage({ snapshot }: { snapshot: SchedulerSnapshot }) {
  const { providers = [], estimatedMicros, day } = snapshot;
  return (
    <View style={styles.stack}>
      <Text style={styles.meta}>
        {day} · Host time{estimatedMicros ? " · Estimated cost $" + (estimatedMicros / 1e6).toFixed(2) : ""}
      </Text>
      {providers.map(p => (
        <View key={p.provider} style={styles.stack}>
          <Text style={styles.label}>
            {providerName(p.provider)} · {p.running}/{p.limit} busy · {p.reserved}
            {p.dailyLimit ? " of " + p.dailyLimit : ""} reserved
          </Text>
          <Text style={styles.meta}>
            {p.succeeded} succeeded · {p.failed} failed · {p.recoveries} recoveries
          </Text>
          {p.retryAt && <Text style={styles.error}>{p.failureCode} · Probe after {formatAt(p.retryAt)}</Text>}
        </View>
      ))}
    </View>
  );
}

export function SchedulerPanel({ serverId, label, snapshot }: {
  serverId: string;
  label: string;
  snapshot: SchedulerSnapshot;
}) {
  const [open, setOpen] = useState(false);
  const control = useControl(serverId);
  if (!control.supported) return null;
  const active = snapshot.mode === "active";
  const dispatch = (mode: "active" | "draining" | "paused") => control.mutate({ action: "dispatch", mode });
  return (
    <View style={styles.inset}>
      <View style={styles.inline}>
        <View style={styles.fill}>
          <Text numberOfLines={1} style={styles.label}>{label} · {snapshot.mode}</Text>
          <Text style={styles.meta}>{snapshot.running}/{snapshot.limit} workers · {snapshot.waiting} waiting</Text>
        </View>
        <Button variant="ghost" size="sm" onPress={() => setOpen(!open)}>{open ? "Hide" : "Manage"}</Button>
      </View>
      {snapshot.warning && <Text style={styles.error}>{snapshot.warning}</Text>}
      {open && (
        <View style={styles.stack}>
          <Usage snapshot={snapshot} />
          <Text style={styles.meta}>
            Pause stops new starts. Drain also tracks when the last worker finishes. Both stay in effect until resumed.
          </Text>
          <View style={styles.row}>
            {active ? (
              <>
                <Button disabled={control.isPending} variant="secondary" size="sm" onPress={() => dispatch("paused")}>Pause all</Button>
                <Button disabled={control.isPending} variant="secondary" size="sm" onPress={() => dispatch("draining")}>Drain</Button>
              </>
            ) : (
              <>
                <Button disabled={control.isPending} size="sm" onPress={() => dispatch("active")}>Resume dispatch</Button>
                {snapshot.warning && (
                  <Button disabled={control.isPending} size="sm" variant="secondary"
                    onPress={() => dispatch(snapshot.mode === "paused" ? "paused" : "draining")}>
                    Retry pause
                  </Button>
                )}
              </>
            )}
          </View>
          {control.error && <Text style={styles.error}>{control.error.message}</Text>}
          {snapshot.workflows?.map(w => (
            <View key={w.name} style={styles.stack}>
              <Text style={styles.label}>{w.name} · {w.status}</Text>
              {w.detail && <Text selectable style={styles.meta}>{w.detail}</Text>}
              {active && w.status !== "running" && (
                <RunButton serverId={serverId} key={w.runId} label="Run workflow"
                  command={{ action: "workflow", id: w.name, expected: w.runId }}
                  detail={"Start all stages of " + w.name + " on " + label + "? Each stage may use quota and change files."} />
              )}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
