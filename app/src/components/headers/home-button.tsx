import { goHome } from "@/utils/home-navigation";
import { House } from "lucide-react-native";
import { Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

export function HomeButton() {
  const { theme } = useUnistyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Home"
      testID="header-home"
      onPress={goHome}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <House size={20} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  button: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.lg,
  },
  pressed: { backgroundColor: theme.colors.surface2 },
}));
