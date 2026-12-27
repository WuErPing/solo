import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { getHostRuntimeStore, useHostAvailability } from "@/runtime/host-runtime";
import { Button } from "@/components/ui/button";

// An idle query can mean the socket isn't ready. Only successful reads can
// establish an empty list. Preserve the previous view during silent recovery.
export function useHostReadState(serverId: string, hasData: boolean, loading: boolean,
  error: string | null, refresh: () => void) {
  const phase = useHostAvailability(serverId);
  const connected = phase === "online";
  const waiting = phase === "connecting" || phase === "silent";
  const issue = connected ? error
    : phase === "offline" ? "Host offline. Retrying automatically."
    : waiting ? null : "Reconnecting to host…";
  return {
    connected,
    pending: !hasData && (waiting || (connected && loading)),
    issue,
    retry: connected ? refresh : () => void getHostRuntimeStore().retryConnection(serverId),
  };
}

export function ReadIssue({ message, retry, busy }: {
  message: string | null;
  retry: () => void;
  busy?: boolean;
}) {
  if (!message) return null;
  return (
    <View style={styles.banner}>
      <Text accessibilityLiveRegion="polite" selectable style={styles.message}>{message}</Text>
      <Button variant="outline" size="sm" onPress={retry} loading={busy}>Retry</Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  banner: {
    backgroundColor: theme.colors.surface2,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  message: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
