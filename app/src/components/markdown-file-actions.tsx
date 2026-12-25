import React from "react";
import { Text, View, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { RefreshCw, SquarePen, SquareTerminal, TextSelect } from "lucide-react-native";
import { isWeb } from "@/constants/platform";

export function MarkdownFileActions({
  content,
  filePath,
  selectMode,
  setSelectMode,
  onNewAgent,
  onNewTmux,
  onRefresh,
}: {
  content: string;
  filePath: string;
  selectMode: boolean;
  setSelectMode: React.Dispatch<React.SetStateAction<boolean>>;
  onNewAgent?: (path: string, quote?: string) => void;
  onNewTmux?: (path: string) => void;
  onRefresh?: () => void;
}) {
  const { theme } = useUnistyles();
  const [quoteError, setQuoteError] = React.useState("");
  const quoteSelection = async () => {
    try {
      const clipboard = await import("expo-clipboard");
      const text = (await clipboard.getStringAsync()).trim();
      if (!text || !content.includes(text)) {
        setQuoteError("Copy a passage from this file first.");
        return;
      }
      setQuoteError("");
      setSelectMode(false);
      onNewAgent?.(filePath, text);
    } catch {
      setQuoteError("Unable to read copied text. Check clipboard permission.");
    }
  };
  return (
    <>
      {selectMode && (
        <View style={styles.selectionHelp}>
          <Text style={styles.newAgentButtonText}>
            {quoteError || "Selecting text. Long press to copy. Tap Done to restore links."}
          </Text>
          {onNewAgent && (
            <Pressable
              style={styles.newAgentButton}
              accessibilityRole="button"
              onPress={quoteSelection}
            >
              <Text style={styles.newAgentButtonText}>
                Quote copied text in last chat or new draft
              </Text>
            </Pressable>
          )}
        </View>
      )}
      <View style={styles.markdownPreviewActions}>
        {onRefresh ? (
          <Pressable
            testID="markdown-refresh"
            accessibilityRole="button"
            accessibilityLabel="Refresh preview"
            onPress={onRefresh}
            style={({ pressed }) => [styles.selectToggleButton, pressed ? { opacity: 0.7 } : null]}
          >
            <RefreshCw size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
        {onNewAgent ? (
          <Pressable
            testID="markdown-new-agent"
            accessibilityRole="button"
            accessibilityLabel="Draft with this file"
            onPress={() => onNewAgent(filePath)}
            style={({ pressed }) => [styles.newAgentButton, pressed ? { opacity: 0.7 } : null]}
          >
            <SquarePen size={16} color={theme.colors.foregroundMuted} />
            <Text style={styles.newAgentButtonText}>Draft</Text>
          </Pressable>
        ) : null}
        {onNewTmux ? (
          <Pressable
            testID="markdown-new-tmux"
            accessibilityRole="button"
            accessibilityLabel="Review and start in tmux"
            onPress={() => onNewTmux(filePath)}
            style={({ pressed }) => [styles.newAgentButton, pressed ? { opacity: 0.7 } : null]}
          >
            <SquareTerminal size={16} color={theme.colors.foregroundMuted} />
            <Text style={styles.newAgentButtonText}>Start in tmux…</Text>
          </Pressable>
        ) : null}
        {isWeb ? null : (
          <Pressable
            testID="markdown-select-toggle"
            accessibilityRole="button"
            accessibilityLabel={selectMode ? "Done selecting text" : "Select text"}
            accessibilityState={{ selected: selectMode }}
            onPress={() => {
              setQuoteError("");
              setSelectMode((value) => !value);
            }}
            style={({ pressed }) => [
              styles.selectToggleButton,
              selectMode ? styles.selectToggleButtonActive : null,
              pressed ? { opacity: 0.7 } : null,
            ]}
          >
            {selectMode ? (
              <Text style={{ color: theme.colors.background }}>Done</Text>
            ) : (
              <TextSelect size={16} color={theme.colors.foregroundMuted} />
            )}
          </Pressable>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  selectionHelp: { gap: 8, padding: 8, backgroundColor: theme.colors.surface1 },
  markdownPreviewActions: {
    flexWrap: "wrap",
    justifyContent: "flex-end",
    padding: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  newAgentButton: {
    minHeight: isWeb ? 36 : 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  newAgentButtonText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  selectToggleButton: {
    minWidth: isWeb ? 36 : 48,
    minHeight: isWeb ? 36 : 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  selectToggleButtonActive: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
}));
