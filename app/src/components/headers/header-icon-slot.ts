import { StyleSheet } from "react-native-unistyles";

export const headerIconSlotStyle = StyleSheet.create((theme) => ({
  slot: {
    width: { xs: 44, md: 36 },
    height: { xs: 44, md: 36 },
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.lg,
  },
  pressed: { backgroundColor: theme.colors.surface2 },
}));
