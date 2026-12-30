import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { UsageQuota } from "@server/client/usage-rpc";

export function usagePercentages(used: number) {
  const percent = (value: number) => `${Number(value.toFixed(2))}%`;
  return `${percent(used)} used · ${percent(Math.max(0, 100 - used))} left`;
}

// Kimi sometimes supplies only the renewal instant. Keep estimates in the
// display layer so they cannot affect quota checks or task admission.
function previousMonth(end: number) {
  const date = new Date(end);
  const day = date.getUTCDate();
  date.setUTCDate(0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.getTime();
}

function windowProgress(quota: UsageQuota, now: number, kimi: boolean) {
  if (!quota.resetAt) return null;
  const end = Date.parse(quota.resetAt);
  if (!Number.isFinite(end)) return null;
  let start = quota.windowStart ? Date.parse(quota.windowStart) : NaN;
  let estimate = false;
  if (!quota.windowStart && kimi) {
    if (quota.name === "5h_limit") {
      start = end - 5 * 3_600_000;
    } else if (quota.name === "limit_month_total" || quota.name === "limit_month_code") {
      start = previousMonth(end);
      estimate = true;
    }
  }
  if (!Number.isFinite(start) || start >= end) return null;
  const percent = Math.max(0, Math.min(100, (now - start) * 100 / (end - start)));
  return { percent, text: `${estimate ? "≈" : ""}${Math.round(percent)}% elapsed` };
}

function resetLabel(quota: UsageQuota, now: number, showDate: boolean): string | null {
  const reset = quota.resetAt ? Date.parse(quota.resetAt) : NaN;
  if (!Number.isFinite(reset)) return quota.resetIn ? `Resets in ${quota.resetIn}` : null;
  if (reset <= now) return "Reset time passed · Refresh to update";
  const minutes = Math.ceil((reset - now) / 60_000);
  const hours = Math.floor(minutes / 60);
  const left = hours >= 24
    ? `${Math.floor(hours / 24)}d ${hours % 24}h`
    : hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
  if (!showDate) return `Resets in ${left}`;
  const at = new Date(reset);
  const day = at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const time = [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
  return `Resets ${day}, ${time} · in ${left}`;
}

interface Props {
  quota: UsageQuota;
  now: number;
  color: string;
  kimi?: boolean;
}

export function QuotaProgress({ quota, now, color, kimi = false }: Props) {
  const resetText = resetLabel(quota, now, kimi);
  const elapsed = windowProgress(quota, now, kimi);
  const used = quota.usedPct;
  return (
    <>
      {used !== null || elapsed ? (
        <View style={styles.bar}>
          <View style={styles.track}>
            {used !== null ? (
              <View style={[styles.fill, { width: `${Math.max(0, Math.min(100, used))}%`, backgroundColor: color }]} />
            ) : null}
          </View>
          {elapsed ? (
            <View style={styles.markerRange}>
              <View testID="usage-window-marker" style={[styles.marker, { left: `${elapsed.percent}%` }]} />
            </View>
          ) : null}
        </View>
      ) : null}
      {elapsed || resetText ? (
        <Text style={styles.caption}>
          {elapsed ? <Text style={styles.elapsed}>{elapsed.text}</Text> : null}
          {elapsed && resetText ? " · " : null}{resetText}
        </Text>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: { height: 14, justifyContent: "center" },
  track: { height: 6, borderRadius: theme.borderRadius.full, backgroundColor: theme.colors.surface2 },
  fill: { height: 6, borderRadius: theme.borderRadius.full },
  // Keep the marker inside the track at 0% and 100%. The outline separates
  // elapsed time from the usage fill even when both happen to be red.
  markerRange: { position: "absolute", top: 0, bottom: 0, left: 2, right: 2 },
  marker: {
    position: "absolute", top: 0, bottom: 0, width: 4, marginLeft: -2,
    borderRadius: 2, borderWidth: 1, borderColor: theme.colors.surface1,
    backgroundColor: theme.colors.palette.red[500],
  },
  caption: {
    fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"],
  },
  elapsed: { fontWeight: theme.fontWeight.medium, color: theme.colors.palette.red[500] },
}));
