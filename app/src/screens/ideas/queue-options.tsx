import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { Button } from "@/components/ui/button";
import { Choices, styles } from "./idea-ui";
import type { IdeaPlan } from "./idea-model";

export function QueueOptions({ serverId, taskId, plan, change }: {
  serverId: string;
  taskId?: string;
  plan: IdeaPlan;
  change: (patch: Partial<IdeaPlan>) => void;
}) {
  const [open, setOpen] = useState(false);
  const client = useHostRuntimeClient(serverId);
  const selected = plan.dependsOn ?? [];
  const query = useQuery({
    queryKey: ["tasks", serverId],
    enabled: !!client && open,
    queryFn: async () => {
      if (!client) throw new Error("Reconnect to view tasks.");
      const result = await client.schedules.ideas({ action: "overview" });
      if (result.error) throw new Error(result.error);
      return result.tasks ?? [];
    },
    retry: false,
    networkMode: "always",
  });
  const names = new Map((query.data ?? []).map((t) => [t.source + ":" + t.id, t.title]));
  names.delete("idea:" + taskId);
  const toggle = (key: string) => {
    const next = selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
    change({ dependsOn: next.length ? next : undefined });
  };
  return (
    <View style={styles.stack}>
      <Text style={styles.label}>Queue priority</Text>
      <Choices
        name="priority"
        values={["-1", "0", "1"]}
        active={String(plan.priority ?? 0)}
        label={(value) => ["Low", "Normal", "High"][Number(value) + 1]}
        onChange={(value) => change({ priority: Number(value) || undefined })}
      />
      <Button size="sm" variant="secondary" onPress={() => setOpen(!open)}>
        {open ? "Hide prerequisites" : selected.length ? `Prerequisites (${selected.length})` : "Choose prerequisites"}
      </Button>
      {open && (
        <>
          <Text style={styles.meta}>
            Wait for the latest run of each selected task on this host to succeed. A missing task blocks this schedule.
          </Text>
          {query.error && <Text style={styles.error}>{query.error.message}</Text>}
          {query.isLoading && <Text style={styles.meta}>Loading tasks…</Text>}
          {query.isSuccess && !names.size && !selected.length && (
            <Text style={styles.meta}>No other tasks on this host.</Text>
          )}
          {[...new Set([...selected, ...names.keys()])].map((key) => (
            <Button key={key} size="sm" variant={selected.includes(key) ? "default" : "secondary"} onPress={() => toggle(key)}>
              {(selected.includes(key) ? "✓ " : "") + (names.get(key) || key)}
            </Button>
          ))}
        </>
      )}
    </View>
  );
}
