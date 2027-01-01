import { memo, useState, useMemo, type ReactNode } from "react";
import { View, Text, Pressable } from "react-native";
import { router } from "expo-router";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { AlertTriangle, ChevronRight, Gauge, Pin, Server } from "lucide-react-native";
import type { UsageQuota, UsageQuotaSnapshot } from "@server/client/usage-rpc";
import { formatTimeAgo } from "@/utils/time";
import { QuotaProgress, usagePercentages } from "./quota-progress";
import { KimiQuotas } from "./kimi-quotas";

export function providerName(value: string): string {
  if (value === "deepseek") return "DeepSeek";
  if (value === "xiaomimimo") return "Xiaomi MiMo";
  if (value.length === 0) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatQuotaValue(value: number | null): string {
  if (value === null) {
    return "—";
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatUpdatedAt(fetchedAt: string): string {
  const date = new Date(fetchedAt);
  if (Number.isNaN(date.getTime())) {
    return "unknown";
  }
  return formatTimeAgo(date);
}

function QuotaRow({ quota, now }: { quota: UsageQuota; now: number }) {
  const { theme } = useUnistyles();

  const barColor = useMemo(() => {
    const pct = quota.usedPct;
    if (pct === null) {
      return theme.colors.foregroundMuted;
    }
    if (pct >= 80) {
      return theme.colors.palette.red[500];
    }
    if (pct >= 50) {
      return theme.colors.palette.amber[500];
    }
    return theme.colors.palette.green[400];
  }, [quota.usedPct, theme]);

  const percentages = quota.usedPct === null ? null : usagePercentages(quota.usedPct);
  const hasAmounts = quota.used !== null || quota.limit !== null;
  const unit = quota.unit ? ` ${quota.unit}` : "";
  const value = quota.used !== null && quota.limit === null
    ? `${formatQuotaValue(quota.used)}${unit}`
    : `${formatQuotaValue(quota.used)}/${formatQuotaValue(quota.limit)}${unit}`;

  return (
    <View style={styles.quotaRow}>
      <View style={styles.quotaHeader}>
        <Text style={styles.quotaLabel}>{quota.label}</Text>
        <Text style={styles.quotaValue}>{hasAmounts ? value : percentages ?? "Unavailable"}</Text>
      </View>
      {hasAmounts && percentages ? <Text style={styles.quotaValue}>{percentages}</Text> : null}
      <QuotaProgress quota={quota} now={now} color={barColor} />
    </View>
  );
}

const QuotaBody = memo(function QuotaBody({ snapshot, now }: { snapshot: UsageQuotaSnapshot; now: number }) {
  return <View style={styles.quotas}>
    {snapshot.provider === "kimi" ? <KimiQuotas quotas={snapshot.quotas} now={now} /> :
      snapshot.quotas.map(quota => <QuotaRow key={quota.name} quota={quota} now={now} />)}
  </View>;
});

const zh = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh");

function refreshLabel(busy: boolean, retry: boolean) {
  if (busy) return zh ? "刷新中…" : "Refreshing…";
  if (retry) return zh ? "重试" : "Retry";
  return zh ? "刷新此项" : "Refresh provider";
}

export function UsageProviderCard({
  provider, snapshot, message, now, hostLabel, handle, pinned, serverId, schedule, saved, refreshProvider,
}: {
  provider: string;
  serverId: string;
  schedule?: { summary: string; detail: string };
  snapshot?: UsageQuotaSnapshot;
  saved?: boolean;
  refreshProvider?: (provider: string) => Promise<void>;
  message?: string;
  now: number;
  hostLabel?: string;
  handle?: ReactNode;
  pinned: boolean;
}) {
  const { theme } = useUnistyles();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const refresh = async () => {
    if (busy || !refreshProvider) return;
    setBusy(true);
    setFailed(false);
    try { await refreshProvider(provider); } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return (
    <View style={styles.card} testID={"usage-card-" + provider}>
      <View style={styles.cardHeader}>
        <View style={styles.cardTitleRow}>
          {handle ?? (!pinned && <Gauge size={16} color={theme.colors.foregroundMuted} />)}
          {pinned && <Pin size={15} color={theme.colors.palette.amber[500]} />}
          <Text style={styles.cardTitle} numberOfLines={1}>{providerName(provider)}</Text>
        </View>
        {snapshot?.plan ? (
          <View style={styles.planBadge}>
            <Text style={styles.planBadgeText} numberOfLines={1}>
              {snapshot.plan.tier ? `${snapshot.plan.name} · ${snapshot.plan.tier}` : snapshot.plan.name}
            </Text>
          </View>
        ) : null}
      </View>

      {hostLabel ? (
        <View style={styles.metaRow}>
          <Server size={12} color={theme.colors.foregroundMuted} />
          <Text style={styles.metaText} numberOfLines={1}>
            {hostLabel}
          </Text>
        </View>
      ) : null}

      {snapshot ? <>
        <QuotaBody snapshot={snapshot} now={now} />
        <Text style={styles.footerText}>{saved ? (zh ? "上次记录" : "Saved") : "Updated"} {formatUpdatedAt(snapshot.fetchedAt)}</Text>
      </> : (
        <View style={styles.warningRow}>
          <AlertTriangle size={14} color={theme.colors.palette.amber[500]} />
          <Text style={styles.warningText}>{message}</Text>
        </View>
      )}
      {refreshProvider && <Pressable accessibilityRole="button" disabled={busy} onPress={refresh}
        style={styles.refresh} accessibilityLabel={(zh ? "刷新 " : "Refresh ") + providerName(provider)}>
        <Text style={styles.footerText}>{refreshLabel(busy, failed || !snapshot)}</Text>
      </Pressable>}
      {schedule && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`View ${providerName(provider)} tasks${hostLabel ? " on " + hostLabel : ""}`}
          testID={"usage-tasks-" + provider}
          onPress={() => router.push({ pathname: "/tasks", params: { serverId, provider } })}
          style={({ pressed }) => [styles.schedule, pressed && { opacity: 0.6 }]}
        >
          <View style={styles.scheduleText}>
            <Text style={styles.scheduleTitle}>{schedule.summary}</Text>
            {!!schedule.detail && <Text style={styles.footerText} numberOfLines={3}>{schedule.detail}</Text>}
          </View>
          <ChevronRight size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  refresh: { minHeight: 40, justifyContent: "center", alignSelf: "flex-start" },
  schedule: {
    flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44,
    borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 8,
  },
  scheduleText: { flex: 1, gap: 4, minWidth: 0 },
  scheduleTitle: { color: theme.colors.foreground, fontWeight: "600", fontSize: theme.fontSize.sm },
  card: {
    // flexGrow only (no flex: 1): when the grid falls back to a column
    // layout (Unistyles web), flex-shrink would squash tall card content.
    flexGrow: 1,
    minWidth: 280,
    maxWidth: "100%",
    padding: 16,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
    gap: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  cardTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  cardTitle: {
    flex: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  planBadge: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    flexShrink: 0,
  },
  planBadgeText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  metaText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  quotas: {
    gap: 12,
  },
  quotaRow: {
    gap: 6,
  },
  quotaHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  quotaLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  quotaValue: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  warningRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  warningText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.palette.amber[500],
  },
  footerText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
