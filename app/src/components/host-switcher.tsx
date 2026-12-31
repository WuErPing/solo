import { router, usePathname } from "expo-router";
import { Check, ChevronDown } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Keyboard, Platform, Pressable, Text, View, type ViewInstance } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Combobox, type ComboboxProps } from "@/components/ui/combobox";
import { availabilityLabel } from "@/runtime/host-recovery";
import { useHostAvailability, useHosts } from "@/runtime/host-runtime";
import { getAllHostsRoute, mapPathnameToServer } from "@/utils/host-routes";

const allHosts = { id: "", label: "All hosts" };
const optionHeight = 48;

function HostStatus({ serverId }: { serverId: string }) {
  const availability = useHostAvailability(serverId);
  return <Text style={styles.subtitle}>{availabilityLabel[availability]}</Text>;
}

type HostOptionProps = Parameters<NonNullable<ComboboxProps["renderOption"]>>[0];

function HostOption({ option, selected, active, onPress }: HostOptionProps) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      testID={option.id ? `switch-host-${option.id}` : "switch-all-hosts"}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      style={({ pressed, hovered }) => [
        styles.option,
        (pressed || hovered || active) && styles.highlight,
      ]}
    >
      <Text style={styles.optionName} numberOfLines={1} ellipsizeMode="middle">
        {option.label}
      </Text>
      {option.id ? <HostStatus serverId={option.id} /> : null}
      <View style={styles.check}>
        {selected && <Check size={18} color={theme.colors.accent} />}
      </View>
    </Pressable>
  );
}

function StatusDot({ serverId }: { serverId: string }) {
  const { theme } = useUnistyles();
  const availability = useHostAvailability(serverId);
  const { green, amber, red } = theme.colors.palette;
  const backgroundColor =
    availability === "online" ? green[400] : availability === "offline" ? red[500] : amber[500];
  return <View style={[styles.dot, { backgroundColor }]} />;
}

export function HostSwitcher({
  serverId,
  title,
  onSwitch,
}: {
  serverId?: string | null;
  title?: string;
  onSwitch?: () => void;
}) {
  const { theme } = useUnistyles();
  const pathname = usePathname();
  const hosts = useHosts();
  const [open, setOpen] = useState(false);
  const anchor = useRef<ViewInstance>(null);
  const aggregate = getAllHostsRoute(pathname);
  const options = useMemo(() => {
    const items = hosts.map((host) => ({ id: host.serverId, label: host.label.trim() || "Host" }));
    return aggregate ? [allHosts, ...items] : items;
  }, [aggregate, hosts]);
  const value = serverId ?? "";
  const label = options.find((item) => item.id === value)?.label ?? "Host";
  const canSwitch = options.some((item) => item.id !== value);

  useEffect(() => {
    if (!open || Platform.OS !== "android") return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      setOpen(false);
      return true;
    });
    return () => handler.remove();
  }, [open]);

  function select(id: string) {
    setOpen(false);
    if (id === value) return;
    const route = id ? mapPathnameToServer(pathname, id) : aggregate;
    if (!route) return;
    onSwitch?.();
    router.replace(route);
  }

  return (
    <>
      <Pressable
        ref={anchor}
        testID={title ? "header-host-switcher" : "sidebar-host-switcher"}
        accessibilityRole={canSwitch ? "button" : "text"}
        accessibilityLabel={[title, label, canSwitch && "Switch host"].filter(Boolean).join(", ")}
        accessibilityState={{ expanded: open }}
        aria-expanded={canSwitch ? open : undefined}
        disabled={!canSwitch}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        style={({ pressed, hovered }) => [
          title ? styles.header : styles.sidebar,
          canSwitch && (pressed || hovered) && styles.highlight,
        ]}
      >
        {title && (
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
        )}
        <View style={styles.row}>
          {!title && serverId && <StatusDot serverId={serverId} />}
          <Text style={title ? styles.subtitle : styles.name} numberOfLines={1} ellipsizeMode="middle">
            {label}
          </Text>
          {canSwitch && <ChevronDown size={14} color={theme.colors.foregroundMuted} />}
        </View>
      </Pressable>
      {open && (
        <Combobox
          anchorRef={anchor}
          title="Switch host"
          desktopPlacement={title ? "bottom-start" : "top-start"}
          desktopMinWidth={280}
          options={options}
          value={value}
          onSelect={select}
          renderOption={(props) => <HostOption {...props} />}
          mobileInitialHeight={hosts.length > 8 ? undefined : 112 + options.length * optionHeight}
          searchable={hosts.length > 8}
          searchPlaceholder="Search hosts..."
          open
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    minWidth: 0,
    minHeight: 44,
    flexShrink: 1,
    justifyContent: "center",
    borderRadius: theme.borderRadius.lg,
    paddingRight: theme.spacing[2],
  },
  sidebar: {
    minWidth: 0,
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    minHeight: optionHeight,
  },
  optionName: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: theme.fontSize.base },
  check: { width: 18 },
  highlight: { backgroundColor: theme.colors.surface2 },
  title: { color: theme.colors.foreground, fontSize: 17, fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", minWidth: 0, gap: theme.spacing[1] },
  dot: { width: 8, height: 8, borderRadius: theme.borderRadius.full },
  subtitle: { flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: 12 },
  name: { flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
