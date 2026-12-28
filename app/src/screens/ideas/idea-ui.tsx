import { createContext, useContext, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { AdaptiveTextInput } from "@/components/adaptive-modal-sheet";

export const SavingIdea = createContext(false);

export function Field({
  label,
  value,
  getInitialValue,
  onChange,
  testID,
  placeholder,
  multiline,
  maxLength,
}: {
  label: string;
  onChange: (v: string) => void;
  testID: string;
  placeholder?: string;
  multiline?: boolean;
  maxLength?: number;
} & (
  | { value: string; getInitialValue?: never }
  | { getInitialValue: () => string; value?: never }
)) {
  // Only seed free text on mount. Replaying a delayed sheet render into the
  // native input can reset the IME selection during mid-string edits.
  const [defaultValue] = useState(getInitialValue);
  const { theme } = useUnistyles();
  const saving = useContext(SavingIdea);
  return (
    <View style={styles.stack}>
      <Text style={styles.label}>{label}</Text>
      <AdaptiveTextInput
        editable={!saving}
        accessibilityLabel={label}
        testID={testID}
        value={value}
        defaultValue={defaultValue}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, multiline && styles.large]}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multiline}
        maxLength={maxLength}
      />
    </View>
  );
}
export function Choices({
  values,
  active,
  label,
  onChange,
  name,
}: {
  values: string[];
  active: string;
  label: (v: string) => string;
  onChange: (v: string) => void;
  name: string;
}) {
  const saving = useContext(SavingIdea);
  return (
    <View style={styles.row}>
      {values.map((v) => (
        <Pressable
          key={v}
          disabled={saving}
          accessibilityRole="button"
          accessibilityState={{ selected: v === active }}
          aria-pressed={v === active}
          testID={`idea-${name}-${v}`}
          style={({ pressed }) => [
            styles.choice,
            v === active && styles.chosen,
            pressed && styles.pressed,
          ]}
          onPress={() => onChange(v)}
        >
          <Text style={[styles.choiceLabel, v === active && styles.active]} numberOfLines={2}>
            {label(v)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.surface0 },
  listHeader: { gap: 14 },
  content: { width: "100%", maxWidth: 800, alignSelf: "center", padding: 16, gap: 14 },
  stack: { gap: 7, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  inline: { flexDirection: "row", alignItems: "center", gap: 10 },
  cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  fill: { flex: 1, minWidth: 0 },
  card: {
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 16,
    backgroundColor: theme.colors.surface1,
  },
  inset: { padding: 12, gap: 5, borderRadius: 12, backgroundColor: theme.colors.surface2 },
  runLabel: { marginTop: 6, fontSize: 13, fontWeight: "600", color: theme.colors.foregroundMuted },
  runToggle: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  status: { textTransform: "capitalize", fontWeight: "600" },
  heading: {
    fontSize: 17,
    lineHeight: 23,
    color: theme.colors.foreground,
    fontWeight: "600",
    flexShrink: 1,
  },
  body: { fontSize: 15, lineHeight: 22, color: theme.colors.foreground },
  label: { fontSize: 14, color: theme.colors.foreground, fontWeight: "600" },
  meta: { fontSize: 13, lineHeight: 19, color: theme.colors.foregroundMuted },
  error: { fontSize: 14, lineHeight: 20, color: theme.colors.destructive },
  active: { color: theme.colors.accent, fontWeight: "600" },
  choice: {
    minHeight: 40,
    justifyContent: "center",
    maxWidth: "100%",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  choiceLabel: { fontSize: 14, color: theme.colors.foregroundMuted },
  chosen: { borderColor: theme.colors.accent, backgroundColor: theme.colors.surface0 },
  pressed: { opacity: 0.65 },
  tabs: {
    padding: 4,
    flexDirection: "row",
    backgroundColor: theme.colors.surface2,
    borderRadius: 14,
    gap: 4,
  },
  tab: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 2,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 10,
  },
  scheduledTab: { flex: 1.45 },
  tabLabel: { fontSize: 13 },
  selected: { backgroundColor: theme.colors.surface0 },
  empty: { alignItems: "center", gap: 12, paddingVertical: 36, paddingHorizontal: 12 },
  center: { textAlign: "center", maxWidth: 330 },
  form: { gap: 17, paddingBottom: 16 },
  input: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    minHeight: 44,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 10,
    fontSize: 15,
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface0,
  },
  large: { minHeight: 124, textAlignVertical: "top" },
}));
