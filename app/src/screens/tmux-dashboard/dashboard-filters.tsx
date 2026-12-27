import React, { useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View, type ViewInstance } from "react-native";
import { ChevronDown, Folder, Search, X } from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Combobox } from "@/components/ui/combobox";
import { shortenPath } from "@/utils/shorten-path";
import {
  emptyFilter,
  tabLabels,
  type DashboardFilter,
  type DashboardTab,
  type filterDashboard,
} from "./dashboard-list";

const hints = {
  agents: "Search agents, sessions, paths",
  "other-panes": "Search panes, sessions, paths",
  history: "Search commands or hosts",
};

type FilterResult = ReturnType<typeof filterDashboard>;

export function DashboardTabs({
  counts,
  selected,
  onSelect,
}: {
  counts: Record<DashboardTab, number>;
  selected: DashboardTab;
  onSelect: (tab: DashboardTab) => void;
}) {
  return (
    <View style={styles.tabs} accessibilityRole="tablist" testID="tmux-tabs">
      {(Object.keys(tabLabels) as DashboardTab[]).map((tab) => {
        const active = selected === tab;
        const title = `${tabLabels[tab]} (${counts[tab]})`;
        return (
          <Pressable
            key={tab}
            testID={`tmux-tab-${tab}`}
            accessibilityRole="tab"
            accessibilityLabel={title}
            accessibilityState={{ selected: active }}
            aria-selected={active}
            onPress={() => onSelect(tab)}
            style={({ pressed }) => [
              styles.tab,
              tab === "other-panes" && styles.wide,
              active && styles.activeTab,
              pressed && styles.pressed,
            ]}
          >
            <Text
              style={[styles.tabText, active && styles.selectedText]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {title}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function DashboardFilters({
  tab,
  filter,
  result,
  total,
  onChange,
}: {
  tab: DashboardTab;
  filter: DashboardFilter;
  result: FilterResult;
  total: number;
  onChange: (next: DashboardFilter) => void;
}) {
  const { theme } = useUnistyles();
  const [open, setOpen] = useState(false);
  const anchor = useRef<ViewInstance>(null);
  const hasFolders = result.folders.length > 2 || Boolean(filter.folder);
  const showNames = result.names.length > 2 || Boolean(filter.name);
  const update = (next: Partial<DashboardFilter>) => onChange({ ...filter, ...next });
  return (
    <View style={styles.filters}>
      <View style={styles.row}>
        <View style={styles.searchBox}>
          <Search size={17} color={theme.colors.foregroundMuted} />
          <TextInput
            testID="tmux-search"
            accessibilityLabel={`Search ${tabLabels[tab]}`}
            placeholder={hints[tab]}
            placeholderTextColor={theme.colors.foregroundMuted}
            value={filter.query}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onChangeText={(query) => update({ query })}
            style={styles.input}
          />
          {filter.query ? (
            <Pressable
              style={styles.clear}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => update({ query: "" })}
            >
              <X size={18} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
        {hasFolders && (
          <>
            <Pressable
              ref={anchor}
              accessibilityRole="button"
              accessibilityLabel="Filter by folder"
              accessibilityState={{ expanded: open, selected: !!filter.folder }}
              testID="tmux-folders"
              style={({ pressed }) => [
                styles.folder,
                !!filter.folder && styles.activeChip,
                pressed && styles.pressed,
              ]}
              onPress={() => {
                Keyboard.dismiss();
                setOpen(true);
              }}
            >
              <Folder size={18} color={theme.colors.foreground} />
              <ChevronDown size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
            <Combobox
              title="Filter by folder"
              anchorRef={anchor}
              desktopMinWidth={320}
              options={result.folders}
              open={open}
              searchable={result.folders.length > 6}
              searchPlaceholder="Find a folder"
              value={filter.folder}
              onOpenChange={setOpen}
              onSelect={(folder) => {
                setOpen(false);
                update({ folder });
              }}
            />
          </>
        )}
      </View>
      {showNames && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          style={styles.choices}
          contentContainerStyle={styles.choiceRow}
          showsHorizontalScrollIndicator={false}
        >
          {result.names.map(({ name, count }) => {
            const selected = filter.name === name;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${name || "All"} (${count})`}
                accessibilityState={{ selected }}
                key={name}
                onPress={() => update({ name: selected ? "" : name })}
                style={({ pressed }) => [
                  styles.chip,
                  selected && styles.activeChip,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.chipText, selected && styles.selectedText]} numberOfLines={1}>
                  {name || "All"}
                </Text>
                <Text style={styles.count}>{count}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      {result.filtered && (
        <View style={styles.summary}>
          <Text style={styles.count} accessibilityLiveRegion="polite">
            {result.rows.length} of {total}
          </Text>
          <Text style={styles.scope} numberOfLines={1} ellipsizeMode="middle">
            {shortenPath(filter.folder)}
          </Text>
          <Pressable
            testID="tmux-clear-filters"
            accessibilityLabel="Clear filters"
            accessibilityRole="button"
            onPress={() => onChange(emptyFilter)}
            style={styles.reset}
          >
            <Text style={[styles.chipText, styles.selectedText]}>Clear filters</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  tabs: {
    flexDirection: "row",
    backgroundColor: theme.colors.surface0,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  tab: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    borderBottomWidth: 3,
    borderBottomColor: "transparent",
    paddingTop: 3,
  },
  wide: { flex: 1.45 },
  activeTab: { borderBottomColor: theme.colors.accentBright },
  tabText: { color: theme.colors.foregroundMuted, fontSize: 14, fontWeight: "500" },
  selectedText: { color: theme.colors.foreground, fontWeight: "700" },
  filters: {
    gap: 8,
    paddingTop: 12,
    paddingHorizontal: 12,
    backgroundColor: theme.colors.surface1,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchBox: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    gap: 8,
    borderRadius: 11,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 42,
    padding: 0,
    fontSize: 14,
    color: theme.colors.foreground,
  },
  clear: { width: 40, height: 42, alignItems: "center", justifyContent: "center" },
  folder: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    borderRadius: 11,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  choices: { flexGrow: 0 },
  choiceRow: { gap: 7, alignItems: "center" },
  chip: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 36,
    gap: 6,
    paddingHorizontal: 12,
    maxWidth: 205,
  },
  activeChip: { borderColor: theme.colors.accentBright, backgroundColor: theme.colors.surface2 },
  chipText: { fontSize: 13, color: theme.colors.foreground, flexShrink: 1 },
  count: { fontSize: 12, color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"] },
  pressed: { backgroundColor: theme.colors.surface2 },
  summary: { flexDirection: "row", alignItems: "center", gap: 10 },
  scope: { flex: 1, color: theme.colors.foreground, fontWeight: "500", fontSize: 12 },
  reset: { justifyContent: "center", minHeight: 34, paddingHorizontal: 4 },
}));
