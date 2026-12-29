import { useState } from "react";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { router } from "expo-router";
import { Monitor, RefreshCw, Search, X } from "lucide-react-native";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { AgentCard, pretty, providerLabel } from "./agent-card";
import { filterRows, rowKey, type Filters } from "./instance";
import { useAgentCenter, useOpenAgent, type Service } from "./use-agent-center";

function Services({ host, active }: { host: Service; active: boolean }) {
  const { theme } = useUnistyles();
  const snapshot = useProvidersSnapshot(host.serverId, { enabled: active && host.online });
  let state = host.count + (host.count === 1 ? " agent" : " agents");
  if (host.loading) state = "Checking…";
  if (!host.supported) state = "Update Solo to list agents";
  if (!host.online) state = "Offline";
  let message = snapshot.error;
  if (!snapshot.supportsSnapshot) message = "Provider status unavailable";
  else if (snapshot.isLoading) message = "Checking providers…";
  else if (!message && !snapshot.entries?.length) message = "No providers reported";
  return (
    <View style={styles.service}>
      <View style={styles.inline}>
        <Monitor
          size={15}
          color={host.online ? theme.colors.accent : theme.colors.foregroundMuted}
        />
        <Text numberOfLines={1} style={[styles.label, styles.fill]}>
          {host.label}
        </Text>
        <Text style={styles.meta}>{state}</Text>
      </View>
      {host.warning ? <Text style={styles.error}>{host.warning}</Text> : null}
      {host.online &&
        (message ? (
          <Text style={styles.meta}>{message}</Text>
        ) : (
          <View style={styles.statuses}>
            {snapshot.entries?.map((entry) => {
              const status = entry.enabled ? pretty(entry.status) : "Disabled";
              return (
                <Text
                  key={entry.provider}
                  style={[styles.meta, entry.enabled && entry.status === "error" && styles.error]}
                >
                  {entry.label || providerLabel(entry.provider)} · {status}
                </Text>
              );
            })}
          </View>
        ))}
    </View>
  );
}

function Chips({
  label,
  options,
  selected,
  choose,
  format,
}: {
  label: string;
  options: string[];
  selected: string;
  choose: (value: string) => void;
  format: (value: string) => string;
}) {
  if (options.length < 2 && !selected) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.inline}
    >
      {[...new Set(["", ...options, selected])].map((value) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: selected === value }}
          key={value}
          onPress={() => choose(value)}
          style={({ pressed }) => [
            styles.chip,
            value === selected && styles.chosen,
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.chipText, value === selected && styles.active]} numberOfLines={1}>
            {value ? format(value) : label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const empty: Filters = { host: "", provider: "", status: "", query: "" };

export function AgentCenterScreen() {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const { active, services, rows, refresh, refreshing } = useAgentCenter();
  const action = useOpenAgent(active);
  const [filters, setFilters] = useState(empty);
  const change = (key: keyof Filters) => (value: string) =>
    setFilters((f) => ({ ...f, [key]: value }));
  const hosts = services.filter((h) => !filters.host || h.serverId === filters.host);
  const visible = filterRows(rows, filters);
  const checked = new Map(services.map((h) => [h.serverId, h.checkedAt]));
  const filtered = Object.values(filters).some(Boolean);
  const clear = () => setFilters(empty);
  const loading = hosts.some((h) => h.loading);
  return (
    <View style={styles.screen}>
      <BackHeader
        title="Agent Center"
        rightContent={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh agents"
            onPress={refresh}
            disabled={refreshing}
            style={styles.refresh}
          >
            <RefreshCw
              size={18}
              color={refreshing ? theme.colors.foregroundMuted : theme.colors.foreground}
            />
          </Pressable>
        }
      />
      <FlatList
        data={visible}
        keyExtractor={rowKey}
        contentContainerStyle={[
          styles.content,
          {
            paddingBottom: insets.bottom + 24,
            paddingLeft: insets.left + 16,
            paddingRight: insets.right + 16,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={styles.stack}>
            <View style={styles.search}>
              <Search size={17} color={theme.colors.foregroundMuted} />
              <TextInput
                accessibilityLabel="Search agents"
                value={filters.query}
                onChangeText={change("query")}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="Search agents, models, paths or IDs"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={styles.input}
              />
              {filters.query ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                  hitSlop={10}
                  onPress={() => change("query")("")}
                >
                  <X size={16} color={theme.colors.foregroundMuted} />
                </Pressable>
              ) : null}
            </View>
            <Chips
              label="All hosts"
              options={services.map((h) => h.serverId)}
              selected={filters.host}
              choose={change("host")}
              format={(id) => services.find((h) => h.serverId === id)?.label ?? "Removed host"}
            />
            {hosts.length > 0 && (
              <View style={styles.services}>
                {hosts.map((host) => (
                  <Services key={host.serverId} host={host} active={active} />
                ))}
              </View>
            )}
            <View style={styles.inline}>
              <Text accessibilityRole="header" style={[styles.heading, styles.fill]}>
                Agents · {visible.length}
              </Text>
              {filtered && (
                <Button variant="ghost" size="sm" onPress={clear}>
                  Clear filters
                </Button>
              )}
            </View>
            <Chips
              label="All agents"
              options={[...new Set(rows.map((r) => r.provider))].sort()}
              selected={filters.provider}
              choose={change("provider")}
              format={providerLabel}
            />
            <Chips
              label="All statuses"
              options={[...new Set(rows.map((r) => r.status))].sort()}
              selected={filters.status}
              choose={change("status")}
              format={pretty}
            />
          </View>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.label}>
              {loading
                ? "Looking for agents…"
                : filtered
                  ? "No matching agents"
                  : "No agents to show"}
            </Text>
            {!services.length && (
              <Button size="sm" onPress={() => router.push("/welcome")}>
                Connect a host
              </Button>
            )}
          </View>
        }
        renderItem={({ item }) => (
          <AgentCard item={item} checkedAt={checked.get(item.serverId) ?? 0} action={action} />
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.surface0 },
  content: { width: "100%", maxWidth: 840, alignSelf: "center", paddingTop: 12, gap: 12 },
  inline: { flexDirection: "row", alignItems: "center", gap: 8 },
  stack: { gap: 10 },
  refresh: { height: 42, width: 42, alignItems: "center", justifyContent: "center" },
  heading: { fontSize: 18, color: theme.colors.foreground, fontWeight: "600" },
  label: { fontSize: 14, color: theme.colors.foreground, fontWeight: "600" },
  fill: { flex: 1, minWidth: 0 },
  meta: { fontSize: 13, lineHeight: 19, color: theme.colors.foregroundMuted },
  error: { fontSize: 13, lineHeight: 19, color: theme.colors.destructive },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: 12,
    paddingHorizontal: 13,
    backgroundColor: theme.colors.surface2,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 46,
    paddingVertical: 10,
    fontSize: 15,
    color: theme.colors.foreground,
  },
  services: {
    borderRadius: 14,
    borderColor: theme.colors.border,
    borderWidth: 1,
    overflow: "hidden",
    gap: 1,
    backgroundColor: theme.colors.border,
  },
  service: {
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: theme.colors.surface1,
  },
  statuses: { flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 4 },
  chip: {
    paddingHorizontal: 13,
    justifyContent: "center",
    minHeight: 38,
    maxWidth: 240,
    borderRadius: 20,
    backgroundColor: theme.colors.surface2,
  },
  chipText: { fontSize: 14, color: theme.colors.foreground },
  chosen: { backgroundColor: theme.colors.accent },
  active: { color: theme.colors.accentForeground, fontWeight: "600" },
  pressed: { opacity: 0.65 },
  empty: { alignItems: "center", gap: 12, paddingVertical: 28 },
}));
