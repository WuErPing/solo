import { useCallback, useMemo } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { LucideIcon } from "lucide-react-native";
import { HEADER_INNER_HEIGHT, HEADER_INNER_HEIGHT_MOBILE } from "@/constants/layout";

interface SidebarHeaderRowProps {
  icon: LucideIcon;
  iconColor?: string;
  label: string;
  onPress: () => void;
  isActive?: boolean;
  compact?: boolean;
  badgeLabel?: string;
  testID?: string;
  nativeID?: string;
  accessibilityLabel?: string;
}

// Standalone headers own their separator. Compact rows share a section
// divider so trailing actions never interrupt the line.
export function SidebarHeaderRow({
  icon: Icon,
  iconColor,
  label,
  onPress,
  isActive = false,
  compact = false,
  badgeLabel,
  testID,
  nativeID,
  accessibilityLabel,
}: SidebarHeaderRowProps) {
  const { theme } = useUnistyles();

  const buttonStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.button,
      compact && styles.compactButton,
      (pressed || Boolean(hovered) || isActive) && styles.buttonHovered,
    ],
    [isActive, compact],
  );

  const renderChildren = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) => {
      const isHighlighted = Boolean(state.hovered) || isActive;
      const resolvedIconColor =
        iconColor ?? (isHighlighted ? theme.colors.foreground : theme.colors.foregroundMuted);
      return (
        <>
          <Icon size={compact ? theme.iconSize.lg : theme.iconSize.md} color={resolvedIconColor} />
          <SidebarHeaderRowLabel label={label} isHighlighted={isHighlighted} compact={compact} />
          {badgeLabel ? <SidebarHeaderRowBadge label={badgeLabel} /> : null}
        </>
      );
    },
    [
      Icon,
      compact,
      iconColor,
      isActive,
      badgeLabel,
      label,
      theme.colors.foreground,
      theme.colors.foregroundMuted,
      theme.iconSize.md,
      theme.iconSize.lg,
    ],
  );

  return (
    <View style={compact ? undefined : styles.container}>
      <Pressable
        onPress={onPress}
        testID={testID}
        nativeID={nativeID}
        accessible
        accessibilityRole="button"
        accessibilityState={{ selected: isActive }}
        accessibilityLabel={accessibilityLabel ?? label}
        style={buttonStyle}
      >
        {renderChildren}
      </Pressable>
    </View>
  );
}

function SidebarHeaderRowLabel({
  label,
  isHighlighted,
  compact,
}: {
  label: string;
  isHighlighted: boolean;
  compact: boolean;
}) {
  const labelStyle = useMemo(
    () => [styles.label, compact && styles.compactLabel, isHighlighted && styles.labelHighlighted],
    [compact, isHighlighted],
  );
  return <Text style={labelStyle}>{label}</Text>;
}

function SidebarHeaderRowBadge({ label }: { label: string }) {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    height: {
      xs: HEADER_INNER_HEIGHT_MOBILE,
      md: HEADER_INNER_HEIGHT,
    },
    paddingHorizontal: theme.spacing[2],
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    userSelect: "none",
  },
  compactButton: {
    minHeight: { xs: 48, md: 38 },
    paddingHorizontal: theme.spacing[2],
    justifyContent: "flex-start",
  },
  compactLabel: {
    fontSize: { xs: theme.fontSize.base, md: theme.fontSize.sm },
    color: theme.colors.foreground,
    flexShrink: 1,
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
  },
  buttonHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  label: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  labelHighlighted: {
    color: theme.colors.foreground,
  },
  badge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 1,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  badgeText: {
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foregroundMuted,
  },
}));
