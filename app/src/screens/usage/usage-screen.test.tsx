/**
 * @vitest-environment jsdom
 */
import { nativeDomProps } from "../../../test-stubs/native-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageResult } from "@/hooks/use-usage";
import type { UsageQuotaSnapshot } from "@server/client/usage-rpc";
import { useUsageLayouts } from "@/stores/usage-layout";
import { UsageCards, UsageEditor } from "./usage-order";
import { UsageDashboardScreen } from "./usage-dashboard-screen";
import { UsageScreen } from "@/screens/usage/usage-screen";

const { usageResult, schedule } = vi.hoisted(() => ({
  schedule: vi.fn(),
  usageResult: {
    current: null as UsageResult | null,
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => undefined },
}));
vi.mock("@/components/draggable-list", () => ({
  DraggableList: ({ data, renderItem, ListFooterComponent, ListEmptyComponent }: {
    data: string[];
    renderItem: (args: {item: string; index: number; drag: () => void}) => React.ReactNode;
    ListFooterComponent?: React.ReactNode;
    ListEmptyComponent?: React.ReactNode;
  }) => <>
    {data.map((item, index) => <React.Fragment key={item}>{renderItem({ item, index, drag: vi.fn() })}</React.Fragment>)}
    {!data.length && ListEmptyComponent}
    {ListFooterComponent}
  </>,
}));

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({bottom: 0}) }));
vi.mock("@/hooks/use-aggregated-usage", () => ({
  useAggregatedUsage: () => ({
    groups: [
      { serverId: "empty", snapshots: [], errors: {} },
      { serverId: "loaded", ...usageResult.current },
    ],
    configuredHosts: [], isInitialLoad: false, isRevalidating: false, refreshAll: vi.fn(),
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({ useHostAvailability: () => "online" }));
vi.mock("../tasks/use-tasks", () => ({ useUsageSchedule: schedule }));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, testID, accessibilityLabel, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("div", { ...nativeDomProps(props), "data-testid": testID, "aria-label": accessibilityLabel }, children),
  Text: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
    React.createElement("span", nativeDomProps(props), children),
  Pressable: ({ children, onPress, testID, accessibilityRole, accessibilityLabel, ...props }: React.PropsWithChildren<{ onPress?: () => void } & Record<string, unknown>>) =>
    React.createElement("button", { type: "button", onClick: onPress, "data-testid": testID, "aria-label": accessibilityLabel, role: accessibilityRole, ...nativeDomProps(props) }, children),
  ScrollView: ({ children, refreshControl, ...props }: React.PropsWithChildren<{ refreshControl?: React.ReactNode } & Record<string, unknown>>) =>
    React.createElement("div", { ...nativeDomProps(props), "data-has-refresh": refreshControl ? "true" : "false" }, refreshControl, children),
  RefreshControl: ({ refreshing }: { refreshing?: boolean }) =>
    React.createElement("div", { "data-refreshing": refreshing ? "true" : "false", "data-testid": "refresh-control" }),
}));

vi.mock("react-native-unistyles", () => {
  const theme = {
    spacing: { 2: 8, 3: 12, 4: 16, 6: 24 },
    fontSize: { sm: 14, base: 15, lg: 18 },
    fontWeight: { medium: "500", semibold: "600" },
    colors: {
      surface0: "#111",
      surface1: "#222",
      surface2: "#333",
      foreground: "#fff",
      foregroundMuted: "#999",
      border: "#444",
      palette: {
        green: { 400: "#4ade80" },
        amber: { 500: "#f59e0b" },
        red: { 500: "#ef4444" },
      },
    },
    borderRadius: { md: 6, lg: 8, xl: 12, full: 9999 },
    iconSize: { md: 20 },
    borderWidth: { 1: 1 },
  };

  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
    },
    useUnistyles: () => ({ theme }),
  };
});

vi.mock("expo-router", () => ({
  router: { navigate: vi.fn() },
}));

vi.mock("@/hooks/use-is-focused", () => ({
  useIsFocused: () => true,
}));

vi.mock("lucide-react-native", () => ({
  Pin: () => null, PinOff: () => null, Eye: () => null, EyeOff: () => null,
  ListOrdered: () => null, GripVertical: () => null, RotateCcw: () => null, Check: () => null,
  AlertTriangle: () => React.createElement("span", { "data-icon": "AlertTriangle" }),
  FolderOpen: () => React.createElement("span", { "data-icon": "FolderOpen" }),
  Gauge: () => React.createElement("span", { "data-icon": "Gauge" }),
  RefreshCw: () => React.createElement("span", { "data-icon": "RefreshCw" }),
  Server: () => React.createElement("span", { "data-icon": "Server" }),
}));

vi.mock("@/components/headers/host-header", () => ({
  HostHeader: ({
    title,
    rightContent,
  }: {
    title: string;
    rightContent?: React.ReactNode;
  }) =>
    React.createElement("header", { "data-testid": "menu-header" }, title, rightContent),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: React.PropsWithChildren<{ onPress?: () => void; testID?: string }>) =>
    React.createElement("button", { type: "button", onClick: onPress, "data-testid": testID }, children),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("div", { "data-testid": "loading-spinner" }),
}));

vi.mock("@/hooks/use-usage", () => ({
  useUsage: () => {
    if (!usageResult.current) {
      throw new Error("Expected usage result");
    }
    return usageResult.current;
  },
}));

vi.mock("@/utils/host-routes", () => ({
  buildHostOpenProjectRoute: (serverId: string) => `/h/${serverId}/open-project`,
}));

function makeUsageQuotaSnapshot(overrides: Partial<UsageQuotaSnapshot> = {}): UsageQuotaSnapshot {
  return {
    provider: "anthropic",
    plan: { name: "Pro", tier: "pro" },
    quotas: [
      {
        name: "5h",
        label: "5h",
        used: 10,
        limit: 100,
        usedPct: 10,
        unit: "requests",
        windowStart: null,
        resetAt: null,
        resetIn: "2h 30m",
      },
    ],
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeUsageResult(overrides: Partial<UsageResult> = {}): UsageResult {
  return {
    snapshots: [],
    errors: {},
    cachedAt: null,
    isLoading: false,
    isInitialLoad: false,
    isRevalidating: false,
    error: null,
    refreshAll: vi.fn(),
    ...overrides,
  };
}

describe("UsageScreen", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  beforeEach(() => {
    useUsageLayouts.setState({layouts: {}});
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    usageResult.current = null;
  });

  it("keeps cached cards rendered but disables offscreen scheduler reads", async () => {
    const group = { serverId: "far", snapshots: [makeUsageQuotaSnapshot({ provider: "kimi" })], errors: {} };
    await act(async () => { root?.render(<UsageCards group={group} active={false} now={0} onEdit={vi.fn()} />); });
    expect(schedule).toHaveBeenLastCalledWith("far", true, false);
    await act(async () => { root?.render(<UsageCards group={group} active now={0} onEdit={vi.fn()} />); });
    expect(schedule).toHaveBeenLastCalledWith("far", true, true);
  });

  it("retains direct drag handles on phones if other hosts have no cards", async () => {
    usageResult.current = makeUsageResult({
      snapshots: ["codex", "kimi"].map(provider => makeUsageQuotaSnapshot({ provider })),
    });
    await act(async () => { root?.render(<UsageDashboardScreen />); });
    expect(container?.querySelector('[data-testid="usage-drag-codex"]')).toBeTruthy();
    expect(container?.querySelector('[data-testid="usage-drag-kimi"]')).toBeTruthy();
  });

  it("does not change the edited host when slower readings arrive or the current host disconnects", async () => {
    const group = (serverId: string) => ({
      serverId, serverLabel: serverId, snapshots: [makeUsageQuotaSnapshot({ provider: "kimi" })], errors: {},
    });
    const show = async (...hosts: string[]) => act(async () => {
      root?.render(<UsageEditor groups={hosts.map(group)} />);
    });
    await show("b");
    await show("a", "b");
    const hide = () => container!.querySelector<HTMLElement>('[data-testid="usage-hide-kimi"]');
    await act(async () => { hide()!.click(); });
    expect(useUsageLayouts.getState().layouts.b?.hidden).toEqual(["kimi"]);
    expect(useUsageLayouts.getState().layouts.a).toBeUndefined();
    await show("a");
    expect(hide()).toBeNull();
    await act(async () => {
      Array.from(container!.querySelectorAll("button")).find(el => el.textContent === "a")!.click();
    });
    expect(hide()).not.toBeNull();
  });

  it("keeps failed providers in place, supports pins and lets users recover an entirely hidden list", async () => {
    usageResult.current = makeUsageResult({
      snapshots: ["deepseek", "codex"].map(provider => makeUsageQuotaSnapshot({ provider })),
      errors: { kimi: "Quota unavailable", codex: "stale error" },
    });
    await act(async () => { root?.render(<UsageScreen serverId="server-1" />); });
    const order = () => [...container!.querySelectorAll('[data-testid^="usage-card-"]')].map(el =>
      el.getAttribute("data-testid")?.slice("usage-card-".length));
    const click = async (id: string) => act(async () => {
      container!.querySelector<HTMLElement>('[data-testid="' + id + '"]')!.click();
    });
    expect(order()).toEqual(["codex", "kimi", "deepseek"]);
    expect(container!.textContent).not.toContain("stale error");
    await click("usage-edit");
    await click("usage-pin-kimi");
    await click("usage-hide-deepseek");
    await click("usage-done");
    expect(order()).toEqual(["kimi", "codex"]);
    await click("usage-edit");
    await click("usage-hide-kimi");
    await click("usage-hide-codex");
    await click("usage-done");
    expect(order()).toEqual([]);
    expect(container!.textContent).not.toContain("solo-usage init");
    await click("usage-manage-hidden");
    await click("usage-show-deepseek");
    await click("usage-done");
    expect(order()).toEqual(["deepseek"]);
    await click("usage-edit");
    await click("usage-reset");
    await click("usage-done");
    expect(order()).toEqual(["codex", "kimi", "deepseek"]);
  });

  it("renders provider cards for loaded snapshots", async () => {
    usageResult.current = makeUsageResult({
      snapshots: [makeUsageQuotaSnapshot()],
    });

    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });

    expect(container?.textContent).toContain("Usage");
    expect(container?.textContent).toContain("Anthropic");
    expect(container?.textContent).toContain("Pro · pro");
    expect(container?.textContent).toContain("10/100 requests");
    expect(container?.textContent).toContain("Resets in 2h 30m");
    expect(container?.textContent).not.toContain("elapsed");
  });

  it("shows percentage-only limits without inventing a request count", async () => {
    const percentageWindow = {
      ...makeUsageQuotaSnapshot().quotas[0]!,
      used: null,
      limit: null,
      unit: "",
    };
    usageResult.current = makeUsageResult({
      snapshots: [
        makeUsageQuotaSnapshot({
          provider: "codex",
          plan: { name: "Pro", tier: "" },
          quotas: [
            { ...percentageWindow, name: "weekly", label: "Weekly", usedPct: 21 },
            { ...percentageWindow, name: "extra", usedPct: 0 },
          ],
        }),
      ],
    });
    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });
    expect(container?.textContent).toContain("Codex");
    expect(container?.textContent).toContain("21% used · 79% left");
    expect(container?.textContent).toContain("0% used · 100% left");
    expect(container?.textContent).not.toContain("—/—");
  });

  function kimiWindow(name: string, label: string, usedPct: number | null, resetAt: string | null = null) {
    return { name, label, usedPct, resetAt, used: null, limit: null, windowStart: null };
  }

  async function renderKimi(quotas: UsageQuotaSnapshot["quotas"]) {
    usageResult.current = makeUsageResult({
      snapshots: [makeUsageQuotaSnapshot({ provider: "kimi", plan: null, quotas })],
    });
    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });
  }

  function markers() {
    return Array.from(container!.querySelectorAll<HTMLElement>('[data-testid="usage-window-marker"]'));
  }

  it("restores the rolling and shared monthly markers and advances them without a refetch", async () => {
    vi.useFakeTimers();
    try {
      // A March 31 renewal needs a February 28 start, not March 3.
      vi.setSystemTime(new Date("2027-03-15T12:00:00Z"));
      const monthly = "2027-03-31T00:00:00Z";
      await renderKimi([
        kimiWindow("5h_limit", "5h Rolling", 40, "2027-03-15T15:00:00Z"),
        kimiWindow("limit_month_total", "Monthly Total", 90, monthly),
        kimiWindow("limit_month_code", "Monthly Code", 90, monthly),
      ]);
      expect(markers().map(node => node.style.left)).toEqual(["40%", "50%"]);
      expect(container?.textContent).toContain("40% elapsed");
      expect(container?.textContent).toContain("≈50% elapsed");
      act(() => vi.advanceTimersByTime(3 * 60_000));
      expect(container?.textContent).toContain("41% elapsed");
      expect(markers()[0]?.style.left).toBe("41%");
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers host windows and keeps the marker red even when the fill ends at the same position", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
      const row = {
        ...kimiWindow("limit_month_total", "Plan", 25, "2026-12-13T00:00:00Z"),
        windowStart: "2026-12-09T00:00:00Z",
      };
      usageResult.current = makeUsageResult({
        snapshots: ["kimi", "codex", "xiaomimimo"].map(provider =>
          makeUsageQuotaSnapshot({provider, quotas: [row]})),
      });
      await act(async () => root?.render(<UsageScreen serverId="server-1" />));
      expect(markers()).toHaveLength(3);
      for (const marker of markers()) {
        expect(marker.style.left).toBe("25%");
        expect(marker.style.backgroundColor).toBe("rgb(239, 68, 68)");
      }
      expect(container?.textContent).not.toContain("≈");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows credit percentages but never invents a window for a balance or an invalid reset", async () => {
    usageResult.current = makeUsageResult({
      snapshots: [
        makeUsageQuotaSnapshot({provider:"qoder", quotas:[{
          ...kimiWindow("plan_credits", "Plan", 0.25), used:5, limit:2000, unit:"credits",
        }]}),
        makeUsageQuotaSnapshot({provider:"kimi", quotas:[
          kimiWindow("limit_month_code", "Monthly", 25, "invalid"),
          {...kimiWindow("parallel", "Parallel", null), limit:3},
        ]}),
        makeUsageQuotaSnapshot({provider:"deepseek", quotas:[
          {...kimiWindow("balance", "Balance", null), used:18, unit:"CNY"},
        ]}),
      ],
    });
    await act(async () => root?.render(<UsageScreen serverId="server-1" />));
    expect(container?.textContent).toContain("5/2000 credits");
    expect(container?.textContent).toContain("0.25% used · 99.75% left");
    expect(container?.textContent).not.toContain("elapsed");
    expect(markers()).toHaveLength(0);
  });

  it("shows Kimi's precise rolling and shared percentages with a live reset clock", async () => {
    vi.useFakeTimers();
    try {
      const now = new Date(2026, 11, 29, 17, 42);
      vi.setSystemTime(now);
      const reset = new Date(2027, 0, 19, 14, 15).toISOString();
      const burst = new Date(now.getTime() + 33 * 60_000).toISOString();
      await renderKimi([
        { ...kimiWindow("5h_limit", "5h Rolling", 12.87, burst), resetIn: "stale" },
        kimiWindow("limit_month_total", "Monthly Total", 34.29, reset),
        kimiWindow("limit_month_code", "Monthly Code", 34.29, reset),
      ]);
      const text = container?.textContent ?? "";
      expect(text).toContain("12.87% used · 87.13% left");
      expect(text).toContain("Monthly Total & Code");
      expect(text.match(/34.29% used/g)).toHaveLength(1);
      expect(text).toContain("65.71% left");
      expect(text).toContain("18:15");
      expect(text).toContain("14:15");
      expect(text).toContain("in 33m");
      expect(text).not.toContain("stale");
      expect(text).not.toContain("Weekly");
      act(() => vi.advanceTimersByTime(60_000));
      expect(container?.textContent).toContain("in 32m");
      act(() => vi.advanceTimersByTime(32 * 60_000));
      expect(container?.textContent).toContain("Refresh to update");
      expect(container?.textContent).not.toContain("in 0m");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps different Kimi code windows, warns at both thresholds and isolates paid credit", async () => {
    const reset = new Date(Date.now() + 86_400_000).toISOString();
    await renderKimi([
      kimiWindow("5h_limit", "5h Rolling", 79.99, reset),
      kimiWindow("limit_month_total", "Monthly Total", 80, reset),
      kimiWindow("limit_month_code", "Monthly Code", 95, reset),
      { ...kimiWindow("extra_usage_balance", "Extra Usage balance", null), used: 9.9, unit: "CNY" },
    ]);
    const text = container?.textContent ?? "";
    expect(text).toContain("Monthly Code");
    expect(text.match(/Low quota/g)).toHaveLength(1);
    expect(text.match(/Critical/g)).toHaveLength(1);
    expect(text).toContain("Extra Usage balance");
    expect(text).toContain("9.90 CNY");
    expect(text).not.toContain("/—");
    expect(text).not.toContain("9.9%");
  });

  it("does not collapse different reset dates or imply missing Kimi values are available", async () => {
    const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    await renderKimi([
      kimiWindow("5h_limit", "5h Rolling", null),
      kimiWindow("limit_month_total", "Monthly Total", 0, later(10)),
      kimiWindow("limit_month_code", "Monthly Code", 0, later(12)),
    ]);
    const text = container?.textContent ?? "";
    expect(text).toContain("Unavailable");
    expect(text).toContain("Monthly Code");
    expect(text.match(/100% left/g)).toHaveLength(2);
    expect(text).not.toContain("—/—");
  });

  it("shows the elapsed window percentage when the quota has a reset window", async () => {
    const now = Date.now();
    usageResult.current = makeUsageResult({
      snapshots: [
        makeUsageQuotaSnapshot({
          quotas: [
            {
              name: "weekly_usage",
              label: "Weekly Usage",
              used: 62,
              limit: 100,
              usedPct: 62,
              unit: "requests",
              windowStart: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
              resetAt: new Date(now + 179 * 60_000).toISOString(),
              resetIn: "stale",
            },
          ],
        }),
      ],
    });

    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });

    expect(container?.textContent).toContain("50% elapsed · Resets in 2h 59m");
  });

  it("keeps both ends of the time marker visible and expires stale countdowns", async () => {
    vi.useFakeTimers();
    try {
      const start = "2026-12-30T04:00:00Z";
      vi.setSystemTime(new Date(start));
      usageResult.current = makeUsageResult({
        snapshots: [makeUsageQuotaSnapshot({ provider: "codex", quotas: [{
          ...kimiWindow("codex_primary", "5h", 100, "2026-12-30T09:00:00Z"),
          windowStart: start, resetIn: "old snapshot",
        }] })],
      });
      await act(async () => root?.render(<UsageScreen serverId="server-1" />));
      expect(markers()[0]?.style.left).toBe("0%");
      expect(container?.textContent).toContain("0% elapsed · Resets in 5h 0m");
      vi.setSystemTime(new Date("2026-12-30T08:59:30Z"));
      act(() => vi.advanceTimersByTime(30_000));
      expect(markers()[0]?.style.left).toBe("100%");
      expect(container?.textContent).toContain("100% elapsed · Reset time passed");
      expect(container?.textContent).not.toContain("old snapshot");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the first read failure actionable without suggesting provider setup", async () => {
    const refreshAll = vi.fn();
    usageResult.current = makeUsageResult({ error: "Request interrupted", refreshAll });
    await act(async () => root?.render(<UsageScreen serverId="server-1" />));
    expect(container?.textContent).toContain("Request interrupted");
    expect(container?.textContent).not.toContain("No usage providers configured");
    const retry = Array.from(container!.querySelectorAll("button")).find((b) => b.textContent === "Retry");
    act(() => retry?.click());
    expect(refreshAll).toHaveBeenCalledWith({ forceRefresh: true });
  });

  it("renders the empty state when no providers are configured", async () => {
    usageResult.current = makeUsageResult();

    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });

    expect(container?.textContent).toContain("No usage providers configured");
    expect(container?.textContent).toContain("solo-usage init");
    expect(container?.textContent).toContain("~/.solo/usage.json");
  });

  it("renders a warning card for per-provider errors", async () => {
    usageResult.current = makeUsageResult({
      errors: { openai: "rate limited" },
    });

    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });

    expect(container?.textContent).toContain("Openai");
    expect(container?.textContent).toContain("rate limited");
  });

  it("shows the loading spinner during the initial load", async () => {
    usageResult.current = makeUsageResult({ isLoading: true, isInitialLoad: true });

    await act(async () => {
      root?.render(<UsageScreen serverId="server-1" />);
    });

    expect(container?.querySelector('[data-testid="loading-spinner"]')).not.toBeNull();
  });
});
