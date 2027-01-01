import { useState, type Ref } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewInstance } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Check, Eye, EyeOff, GripVertical, ListOrdered, Pin, PinOff, RefreshCw, RotateCcw } from "lucide-react-native";
import { DraggableList, type DraggableRenderItemInfo } from "@/components/draggable-list";
import { Button } from "@/components/ui/button";
import type { UsageResult } from "@/hooks/use-usage";
import { arrangeProviders, useUsageLayouts } from "@/stores/usage-layout";
import { providerName, UsageProviderCard } from "./usage-provider-card";
import { useUsageSchedule } from "../tasks/use-tasks";
import { providerSchedule } from "./usage-scheduling";

type Group = Pick<UsageResult, "snapshots" | "errors" | "saved" | "refreshProvider"> & { serverId: string; serverLabel?: string };
const zh = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh");
const edit = zh ? "排序" : "Edit";
const done = zh ? "完成" : "Done";
const refresh = zh ? "刷新" : "Refresh";
const keyOf = (id: string) => id;

export function UsageActions({ editing, setEditing, hasData, busy, pending, onRefresh }: {
  editing: boolean; setEditing: (value: boolean) => void;
  hasData: boolean; busy: boolean; pending: boolean; onRefresh: () => void;
}) {
  return <View style={styles.actions}>
    {!editing && <Button variant="ghost" size="sm" leftIcon={RefreshCw} onPress={onRefresh}
      accessibilityLabel={refresh} loading={busy} disabled={pending} testID="usage-refresh-button"
      style={styles.action}>
      {!hasData ? refresh : null}
    </Button>}
    {(editing || hasData) && <Button variant={editing ? "default" : "ghost"} size="sm"
      leftIcon={editing ? Check : ListOrdered} testID={editing ? "usage-done" : "usage-edit"}
      onPress={() => setEditing(!editing)}>{editing ? done : edit}</Button>}
  </View>;
}

function useCards(group: Group) {
  const { serverId, snapshots, errors } = group;
  const layout = useUsageLayouts((s) => s.layouts[serverId]);
  const change = useUsageLayouts((s) => s.change);
  const ids = [...snapshots.map((snapshot) => snapshot.provider), ...Object.keys(errors)];
  const cards = arrangeProviders(ids, layout);
  return {
    ...cards,
    move: (order: string[]) => change(serverId, { order }),
    pin: (pin: string) => change(serverId, { pin }),
    hide: (hide: string) => change(serverId, { hide }),
    reset: () => change(serverId, "reset"),
  };
}

type Cards = ReturnType<typeof useCards>;

function Handle({ row, cards }: { row: DraggableRenderItemInfo<string>; cards: Cards }) {
  const { theme } = useUnistyles();
  const { dragHandleProps, item, drag } = row;
  const label = (zh ? "移动 " : "Move ") + providerName(item);
  const icon = <GripVertical size={18} color={theme.colors.foregroundMuted} />;
  if (Platform.OS === "web") {
    return <View {...dragHandleProps?.attributes} {...dragHandleProps?.listeners}
      ref={dragHandleProps?.setActivatorNodeRef as Ref<ViewInstance>}
      accessibilityLabel={label} testID={"usage-drag-" + item} style={styles.webHandle}>{icon}</View>;
  }
  return <Pressable onLongPress={drag} delayLongPress={250} accessibilityRole="adjustable"
    accessibilityLabel={label} accessibilityHint={zh ? "长按上下拖动" : "Hold and drag to reorder"}
    accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
    onAccessibilityAction={({ nativeEvent }) => {
      const next = cards.visible.slice();
      const i = next.indexOf(item);
      const to = i + (nativeEvent.actionName === "increment" ? 1 : -1);
      if (i < 0 || !next[to]) return;
      [next[i], next[to]] = [next[to], next[i]];
      cards.move(next);
    }}
    testID={"usage-drag-" + item} style={styles.handle}>{icon}</Pressable>;
}

function movable(cards: Cards, id: string) {
  return cards.visible.some((other) => other !== id && cards.pinned.includes(other) === cards.pinned.includes(id));
}

export function UsageCards({ group, now, onEdit, list, active = true }: {
  active?: boolean;
  group: Group; now: number; onEdit: () => void;
  list?: { refreshing: boolean; onRefresh: () => void };
}) {
  const cards = useCards(group);
  const overview = useUsageSchedule(group.serverId, cards.visible.length > 0, active);
  if (!cards.visible.length) {
    if (!cards.hidden.length) return null;
    return <View style={styles.empty}>
      {group.serverLabel && <Text style={styles.name}>{group.serverLabel}</Text>}
      <Text style={styles.hint}>{zh ? "所有用量卡片均已隐藏" : "All usage cards are hidden"}</Text>
      <Button testID="usage-manage-hidden" onPress={onEdit}>{zh ? "管理卡片" : "Manage cards"}</Button>
    </View>;
  }

  const card = (id: string, row?: DraggableRenderItemInfo<string>) =>
    <UsageProviderCard key={id} provider={id} snapshot={group.snapshots.find((s) => s.provider === id)}
      serverId={group.serverId} schedule={providerSchedule(id, overview)}
      saved={group.saved} refreshProvider={!list?.refreshing ? group.refreshProvider : undefined}
      now={now} message={group.errors[id]} hostLabel={group.serverLabel} pinned={cards.pinned.includes(id)}
      handle={row && movable(cards, id) ? <Handle row={row} cards={cards} /> : undefined} />;
  if (!list) return <>{cards.visible.map((id) => card(id))}</>;
  return <DraggableList {...list} useDragHandle data={cards.visible} keyExtractor={keyOf}
    onDragEnd={cards.move} contentContainerStyle={styles.list}
    renderItem={(row) => <View style={[styles.cell, row.isActive && styles.active]}>{card(row.item, row)}</View>} />;
}

export function UsageEditor({ groups, initialHost }: { groups: Group[]; initialHost?: string }) {
  const available = groups.filter((group) => group.snapshots.length || Object.keys(group.errors).length);
  // A slower host can be inserted ahead of the host already being edited.
  const [selected, setSelected] = useState(() => initialHost || available[0]?.serverId);
  const group = available.find((item) => item.serverId === selected);
  return <View style={styles.editor}>
    {(available.length > 1 || !group) && <View><ScrollView horizontal contentContainerStyle={styles.hosts}>
      {available.map((host) => <Button key={host.serverId} size="sm"
        variant={host === group ? "default" : "outline"}
        onPress={() => setSelected(host.serverId)}>{host.serverLabel}</Button>)}
    </ScrollView></View>}
    {group ? <EditList key={group.serverId} group={group} /> :
      <View style={styles.empty}><Text style={styles.hint}>
        {zh ? "当前主机暂无用量数据" : "Usage is unavailable for this host"}
      </Text></View>}
  </View>;
}

function EditList({ group }: { group: Group }) {
  const cards = useCards(group);
  const { theme } = useUnistyles();
  const show = zh ? "显示" : "Show";
  const hide = zh ? "隐藏" : "Hide";
  return <DraggableList data={cards.visible} keyExtractor={keyOf} useDragHandle onDragEnd={cards.move}
    contentContainerStyle={styles.list} testID="usage-editor"
    ListHeaderComponent={<Text style={styles.hint}>
      {zh ? "长按左侧手柄上下拖动。置顶卡片始终排在前面。" : "Drag the handles to reorder. Pinned cards stay at the top."}
    </Text>}
    renderItem={(row) => {
      const id = row.item;
      const name = providerName(id);
      const pinned = cards.pinned.includes(id);
      const pin = pinned ? (zh ? "取消置顶" : "Unpin") : (zh ? "置顶" : "Pin");
      return <View style={[styles.row, row.isActive && styles.active]} testID={"usage-row-" + id}>
        {movable(cards, id) ? <Handle row={row} cards={cards} /> : <View style={styles.handle} />}
        <Text style={styles.name} numberOfLines={2}>{name}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={pin + " " + name}
          testID={"usage-pin-" + id} onPress={() => cards.pin(id)} style={styles.tool}>
          {pinned ? <PinOff size={16} color={theme.colors.palette.amber[500]} /> :
            <Pin size={16} color={theme.colors.foregroundMuted} />}
          <Text style={styles.toolLabel}>{pin}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={hide + " " + name}
          testID={"usage-hide-" + id} onPress={() => cards.hide(id)} style={styles.tool}>
          <EyeOff size={16} color={theme.colors.foregroundMuted} />
          <Text style={styles.toolLabel}>{hide}</Text>
        </Pressable>
      </View>;
    }}
    ListFooterComponent={<View>
      {!!cards.hidden.length && <Text style={styles.hint}>{zh ? "已隐藏" : "Hidden"}</Text>}
      {cards.hidden.map((id) => <View key={id} style={[styles.row, styles.hidden]}>
        <Text numberOfLines={2} style={styles.name}>{providerName(id)}</Text>
        <Button variant="ghost" size="sm" leftIcon={Eye} accessibilityLabel={show + " " + providerName(id)}
          testID={"usage-show-" + id} onPress={() => cards.hide(id)}>{show}</Button>
      </View>)}
      <Button variant="ghost" leftIcon={RotateCcw} testID="usage-reset" onPress={cards.reset}>
        {zh ? "恢复默认排序并显示全部" : "Reset order and show all"}
      </Button>
    </View>}
  />;
}

const grip = { width: 40, height: 44, alignItems: "center", justifyContent: "center", marginVertical: -10, marginLeft: -12 } as const;
const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", alignItems: "center" },
  action: { minWidth: 40, height: 42 },
  handle: grip,
  webHandle: { ...grip, _web: { cursor: "grab", touchAction: "none" } },
  cell: { marginBottom: 12 },
  list: { padding: 16, paddingBottom: 36 },
  active: { opacity: 0.88, elevation: 5 },
  empty: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  editor: { flex: 1, width: "100%", maxWidth: 640, alignSelf: "center" },
  hosts: { paddingHorizontal: 16, paddingTop: 12, gap: 8 },
  hint: { color: theme.colors.foregroundMuted, fontSize: 14, lineHeight: 21, marginBottom: 14, marginTop: 4 },
  row: { flexDirection: "row", alignItems: "center", paddingLeft: 14, paddingRight: 4, paddingVertical: 6,
    borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border, marginBottom: 10, backgroundColor: theme.colors.surface1 },
  name: { flex: 1, fontSize: 15, fontWeight: "600", color: theme.colors.foreground },
  tool: { minHeight: 44, flexDirection: "row", gap: 4, alignItems: "center", justifyContent: "center", paddingHorizontal: 9 },
  toolLabel: { fontSize: 13, color: theme.colors.foregroundMuted },
  hidden: { paddingLeft: 16, minHeight: 56 },
}));
