import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { AlertTriangle } from "lucide-react-native";
import type { UsageQuota } from "@server/client/usage-rpc";
import { QuotaProgress, usagePercentages } from "./quota-progress";

function visibleQuotas(quotas: UsageQuota[]) {
  const total = quotas.find((q) => q.name === "limit_month_total");
  const code = quotas.find((q) => q.name === "limit_month_code");
  // Retain both measurements in the host snapshot for scheduling. Only
  // combine them on screen when the amount and renewal instant agree.
  if (
    total && code &&
    total.usedPct !== null && total.usedPct === code.usedPct &&
    total.windowStart === code.windowStart &&
    total.resetAt && code.resetAt &&
    Date.parse(total.resetAt) === Date.parse(code.resetAt)
  ) {
    return quotas
      .filter((q) => q !== code)
      .map((q) => q === total ? { ...q, label: "Monthly Total & Code" } : q);
  }
  return quotas;
}

function KimiInfoRow({ quota }: { quota: UsageQuota }) {
  const balance = quota.used !== null && quota.unit
    ? `${quota.used.toFixed(2)} ${quota.unit}`
    : null;
  const amount = quota.name === "parallel" ? quota.limit : balance;
  return (
    <View style={styles.header}>
      <Text style={styles.label}>{quota.label}</Text>
      <Text style={styles.detail}>{amount ?? "Unavailable"}</Text>
    </View>
  );
}

function KimiQuotaRow({ quota, now }: { quota: UsageQuota; now: number }) {
  const { theme } = useUnistyles();
  const { palette } = theme.colors;
  const pct = quota.usedPct;
  const reset = quota.resetAt ? Date.parse(quota.resetAt) : NaN;
  const expired = reset <= now;
  const critical = pct !== null && pct >= 95;
  const warning = pct !== null && pct >= 80 && !expired;
  const color = expired
    ? theme.colors.foregroundMuted
    : critical ? palette.red[500] : warning ? palette.amber[500] : palette.green[400];
  const label = quota.name === "weekly_usage" ? "Plan usage (legacy)" : quota.label;

  return (
    <View style={styles.row}>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        {warning ? (
          <View style={styles.warning}>
            <AlertTriangle size={14} color={color} />
            <Text style={[styles.label, { color }]}>
              {pct >= 100 ? "Quota exhausted" : critical ? "Critical" : "Low quota"}
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.detail}>
        {pct === null ? "Unavailable" : usagePercentages(pct)}
      </Text>
      <QuotaProgress quota={quota} now={now} color={color} kimi />
    </View>
  );
}

export function KimiQuotas({ quotas, now }: { quotas: UsageQuota[]; now: number }) {
  return visibleQuotas(quotas).map((quota) =>
    quota.name === "extra_usage_balance" || quota.name === "parallel" ? (
      <KimiInfoRow key={quota.name} quota={quota} />
    ) : (
      <KimiQuotaRow key={quota.name} quota={quota} now={now} />
    ),
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { gap: 6 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 6,
  },
  warning: { flexDirection: "row", alignItems: "center", gap: 4 },
  label: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  detail: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
}));
