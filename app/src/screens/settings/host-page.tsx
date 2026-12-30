import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, Text, TextInput, type TextInputInstance, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { router } from "expo-router";
import { ChevronRight, Gauge, Globe, Monitor, Pencil, Trash2 } from "lucide-react-native";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import {
  useHostRuntimeSnapshot,
  useHostMutations,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { isNative } from "@/constants/platform";
import { formatConnectionStatus, getConnectionStatusTone } from "@/utils/daemons";
import { buildAssistantSettingsRoute } from "@/utils/host-routes";
import { settingsStyles } from "@/styles/settings";
import { Button } from "@/components/ui/button";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { SettingsSection } from "@/screens/settings/settings-section";
import { OperationsSection } from "@/screens/settings/operations-section";
import { HostTraceCard } from "@/screens/settings/host-trace-card";
import {
  runConnectionSpeedTest,
  SpeedTestPanel,
  type SpeedTestState,
} from "@/screens/settings/host-speed-test";
import { PairDeviceModal } from "@/desktop/components/pair-device-modal";
import { LocalDaemonSection } from "@/desktop/components/desktop-updates-section";

function formatHostConnectionLabel(connection: HostConnection): string {
  if (connection.type === "relay") {
    return `Relay (${connection.relayEndpoint})`;
  }
  if (connection.type === "directSocket" || connection.type === "directPipe") {
    return `Local (${connection.path})`;
  }
  return `TCP (${connection.endpoint})`;
}

function formatActiveConnectionBadge(
  activeConnection: { type: HostConnection["type"]; display: string } | null,
  theme: ReturnType<typeof useUnistyles>["theme"],
): { icon: React.ReactNode; text: string } | null {
  if (!activeConnection) return null;
  if (activeConnection.type === "relay") {
    return {
      icon: <Globe size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />,
      text: "Relay",
    };
  }
  if (activeConnection.type === "directSocket" || activeConnection.type === "directPipe") {
    return {
      icon: <Monitor size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />,
      text: "Local",
    };
  }
  return {
    icon: <Monitor size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />,
    text: activeConnection.display,
  };
}

function formatDaemonVersionBadge(version: string | null): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

export interface HostPageProps {
  serverId: string;
  onHostRemoved?: () => void;
}

export function HostPage({ serverId, onHostRemoved }: HostPageProps) {
  const daemons = useHosts();
  const host = daemons.find((entry) => entry.serverId === serverId) ?? null;
  const { theme } = useUnistyles();
  const snapshot = useHostRuntimeSnapshot(serverId);
  const isLocalDaemon = useIsLocalDaemon(serverId);

  const daemonVersion = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.version ?? null,
  );

  const connectionStatus = snapshot?.connectionStatus ?? "connecting";
  const activeConnection = snapshot?.activeConnection ?? null;
  const lastError = snapshot?.lastError ?? null;
  const statusLabel = formatConnectionStatus(connectionStatus);
  const statusTone = getConnectionStatusTone(connectionStatus);
  let statusColor: string;
  if (statusTone === "success") {
    statusColor = theme.colors.palette.green[400];
  } else if (statusTone === "warning") {
    statusColor = theme.colors.palette.amber[500];
  } else if (statusTone === "error") {
    statusColor = theme.colors.destructive;
  } else {
    statusColor = theme.colors.foregroundMuted;
  }
  let statusPillBg: string;
  if (statusTone === "success") {
    statusPillBg = "rgba(74, 222, 128, 0.1)";
  } else if (statusTone === "warning") {
    statusPillBg = "rgba(245, 158, 11, 0.1)";
  } else if (statusTone === "error") {
    statusPillBg = "rgba(248, 113, 113, 0.1)";
  } else {
    statusPillBg = "rgba(161, 161, 170, 0.1)";
  }
  const connectionBadge = formatActiveConnectionBadge(activeConnection, theme);
  const versionBadgeText = formatDaemonVersionBadge(daemonVersion);
  const connectionError =
    typeof lastError === "string" && lastError.trim().length > 0 ? lastError.trim() : null;

  const statusPillStyle = useMemo(
    () => [styles.statusPill, { backgroundColor: statusPillBg }],
    [statusPillBg],
  );
  const statusDotStyle = useMemo(
    () => [styles.statusDot, { backgroundColor: statusColor }],
    [statusColor],
  );
  const statusTextStyle = useMemo(() => [styles.statusText, { color: statusColor }], [statusColor]);

  if (!host) {
    return (
      <View testID={`settings-host-page-${serverId}`}>
        <View style={EMPTY_CARD_STYLE}>
          <Text style={styles.emptyText}>Host not found</Text>
        </View>
      </View>
    );
  }

  return (
    <View testID={`settings-host-page-${serverId}`}>
      <View style={styles.identityBadges} testID="host-page-identity">
        <View style={statusPillStyle}>
          <View style={statusDotStyle} />
          <Text style={statusTextStyle}>{statusLabel}</Text>
        </View>
        {connectionBadge ? (
          <View style={styles.badgePill}>
            {connectionBadge.icon}
            <Text style={styles.badgeText} numberOfLines={1}>
              {connectionBadge.text}
            </Text>
          </View>
        ) : null}
        {versionBadgeText ? (
          <View style={styles.badgePill}>
            <Text style={styles.badgeText} numberOfLines={1}>
              {versionBadgeText}
            </Text>
          </View>
        ) : null}
      </View>
      {connectionError ? <Text style={styles.errorText}>{connectionError}</Text> : null}

      <ConnectionsSection host={host} />

      <SettingsSection title="Terminal">
        <View style={settingsStyles.card}>
          <Pressable style={settingsStyles.row} testID="host-page-assistant" accessibilityRole="button"
            onPress={() => router.push(buildAssistantSettingsRoute(serverId))}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>AI Terminal Assistant</Text>
              <Text style={settingsStyles.rowHint}>Providers, analysis model and input preferences</Text>
            </View>
            <ChevronRight size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
      </SettingsSection>

      <HostTraceCard host={host} />

      {isLocalDaemon ? (
        <SettingsSection title="Pair devices">
          <PairDeviceRow />
        </SettingsSection>
      ) : null}
      {isLocalDaemon ? <LocalDaemonSection /> : null}

      <OperationsSection serverId={serverId} hostLabel={host.label} />

      <RemoveHostSection host={host} onRemoved={onHostRemoved} />
    </View>
  );
}

export function HostRenameButton({ host }: { host: HostProfile }) {
  const { theme } = useUnistyles();
  const { renameHost } = useHostMutations();
  const [isEditing, setIsEditing] = useState(false);
  const [draftLabel, setDraftLabel] = useState(host.label ?? "");
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);

  const [prevHostKey, setPrevHostKey] = useState(`${host.serverId}:${host.label}`);
  const currentHostKey = `${host.serverId}:${host.label}`;
  if (prevHostKey !== currentHostKey) {
    setPrevHostKey(currentHostKey);
    setDraftLabel(host.label ?? "");
  }

  useEffect(() => {
    if (isEditing) {
      const timeout = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timeout);
    }
    return undefined;
  }, [isEditing]);

  const handleSave = useCallback(async () => {
    const nextLabel = draftLabel.trim();
    if (!nextLabel) {
      Alert.alert("Label required", "Enter a label for this host.");
      return;
    }
    if (isSaving) return;
    if (nextLabel === host.label.trim()) {
      setIsEditing(false);
      return;
    }
    try {
      setIsSaving(true);
      await renameHost(host.serverId, nextLabel);
      setIsEditing(false);
    } catch (error) {
      console.error("[HostPage] Failed to rename host", error);
      Alert.alert("Error", "Unable to save host");
    } finally {
      setIsSaving(false);
    }
  }, [draftLabel, host.label, host.serverId, isSaving, renameHost]);

  const handleCancel = useCallback(() => {
    if (isSaving) return;
    setDraftLabel(host.label ?? "");
    setIsEditing(false);
  }, [host.label, isSaving]);

  const handleStartEdit = useCallback(() => {
    setDraftLabel(host.label ?? "");
    setIsEditing(true);
  }, [host.label]);

  const handleSavePress = useCallback(() => {
    void handleSave();
  }, [handleSave]);

  return (
    <>
      <Pressable
        onPress={handleStartEdit}
        hitSlop={8}
        style={styles.identityEditButton}
        accessibilityRole="button"
        accessibilityLabel="Edit label"
        testID="host-page-label-edit-button"
      >
        <Pencil size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
      </Pressable>

      <AdaptiveModalSheet
        visible={isEditing}
        onClose={handleCancel}
        title="Rename host"
        testID="host-page-rename-modal"
      >
        <View style={styles.renameBody}>
          <TextInput
            ref={inputRef}
            value={draftLabel}
            onChangeText={setDraftLabel}
            placeholder="My Host"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!isSaving}
            onSubmitEditing={handleSavePress}
            style={styles.renameInput}
            testID="host-page-label-input"
          />
          <View style={styles.renameActions}>
            <Button
              variant="secondary"
              size="sm"
              style={FLEX_1_STYLE}
              onPress={handleCancel}
              disabled={isSaving}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              style={FLEX_1_STYLE}
              onPress={handleSavePress}
              disabled={isSaving}
              testID="host-page-label-save"
            >
              {isSaving ? "Saving..." : "Save"}
            </Button>
          </View>
        </View>
      </AdaptiveModalSheet>
    </>
  );
}

function ConnectionsSection({ host }: { host: HostProfile }) {
  const { removeConnection } = useHostMutations();
  const snapshot = useHostRuntimeSnapshot(host.serverId);
  const probeByConnectionId = snapshot?.probeByConnectionId ?? new Map();
  const [pendingRemoveConnection, setPendingRemoveConnection] = useState<{
    connectionId: string;
    title: string;
  } | null>(null);
  const [isRemovingConnection, setIsRemovingConnection] = useState(false);

  const handleRequestRemove = useCallback((connection: HostConnection) => {
    setPendingRemoveConnection({
      connectionId: connection.id,
      title: formatHostConnectionLabel(connection),
    });
  }, []);

  const handleCloseConfirm = useCallback(() => {
    if (isRemovingConnection) return;
    setPendingRemoveConnection(null);
  }, [isRemovingConnection]);

  const handleCancelConfirm = useCallback(() => {
    setPendingRemoveConnection(null);
  }, []);

  const handleConfirmRemove = useCallback(() => {
    if (!pendingRemoveConnection || host.connections.length <= 1) return;
    const { connectionId } = pendingRemoveConnection;
    setIsRemovingConnection(true);
    void removeConnection(host.serverId, connectionId)
      .then(() => setPendingRemoveConnection(null))
      .catch((error) => {
        console.error("[HostPage] Failed to remove connection", error);
        Alert.alert("Error", "Unable to remove connection");
      })
      .finally(() => setIsRemovingConnection(false));
  }, [pendingRemoveConnection, removeConnection, host.serverId, host.connections.length]);

  return (
    <SettingsSection title="Connections">
      <View style={settingsStyles.card} testID="host-page-connections-card">
        {host.connections.map((conn, index) => {
          const probe = probeByConnectionId.get(conn.id);
          return (
            <ConnectionRow
              key={conn.id}
              serverId={host.serverId}
              connection={conn}
              showBorder={index > 0}
              latencyMs={probe?.status === "available" ? probe.latencyMs : undefined}
              latencyLoading={!probe || probe.status === "pending"}
              latencyError={probe?.status === "unavailable"}
              onRemove={host.connections.length > 1 ? handleRequestRemove : undefined}
            />
          );
        })}
      </View>

      {pendingRemoveConnection && host.connections.length > 1 ? (
        <AdaptiveModalSheet
          title="Remove connection"
          visible
          onClose={handleCloseConfirm}
          testID="remove-connection-confirm-modal"
        >
          <Text style={styles.confirmText}>
            Remove {pendingRemoveConnection.title}? This cannot be undone.
          </Text>
          <View style={styles.confirmActions}>
            <Button
              variant="secondary"
              size="sm"
              style={FLEX_1_STYLE}
              onPress={handleCancelConfirm}
              disabled={isRemovingConnection}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              style={FLEX_1_STYLE}
              onPress={handleConfirmRemove}
              disabled={isRemovingConnection}
              testID="remove-connection-confirm"
            >
              Remove
            </Button>
          </View>
        </AdaptiveModalSheet>
      ) : null}
    </SettingsSection>
  );
}

function ConnectionRow({
  serverId,
  connection,
  showBorder,
  latencyMs,
  latencyLoading,
  latencyError,
  onRemove,
}: {
  serverId: string;
  connection: HostConnection;
  showBorder: boolean;
  latencyMs: number | null | undefined;
  latencyLoading: boolean;
  latencyError: boolean;
  onRemove?: (connection: HostConnection) => void;
}) {
  const { theme } = useUnistyles();
  const title = formatHostConnectionLabel(connection);
  const [speedTest, setSpeedTest] = useState<SpeedTestState>({ status: "idle" });
  const [isBreakdownOpen, setIsBreakdownOpen] = useState(false);
  const speedTestRunIdRef = useRef(0);

  const latencyText = (() => {
    if (latencyLoading) return "...";
    if (latencyError) return "Timeout";
    if (latencyMs != null) return `${latencyMs}ms`;
    return "\u2014";
  })();
  const latencyColor = latencyError ? theme.colors.palette.red[300] : theme.colors.foregroundMuted;

  const handlePressRemove = useCallback(() => {
    onRemove?.(connection);
  }, [onRemove, connection]);

  const runSpeedTest = useCallback(async () => {
    const runId = ++speedTestRunIdRef.current;
    setSpeedTest({ status: "running" });
    setIsBreakdownOpen(true);
    try {
      const result = await runConnectionSpeedTest(serverId, connection);
      if (speedTestRunIdRef.current !== runId) return;
      setSpeedTest({ status: "success", result });
    } catch (error) {
      if (speedTestRunIdRef.current !== runId) return;
      setSpeedTest({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [serverId, connection]);

  const handleSpeedTestPress = useCallback(() => {
    if (speedTest.status === "running") return;
    if (speedTest.status === "idle" || speedTest.status === "error") {
      void runSpeedTest();
      return;
    }
    setIsBreakdownOpen((open) => !open);
  }, [speedTest.status, runSpeedTest]);

  const containerStyle = useMemo(() => showBorder && settingsStyles.rowBorder, [showBorder]);
  const latencyTextStyle = useMemo(
    () => [styles.connectionLatency, { color: latencyColor }],
    [latencyColor],
  );
  const destructiveTextStyle = useMemo(
    () => ({ color: theme.colors.destructive }),
    [theme.colors.destructive],
  );

  return (
    <View style={containerStyle}>
      <View style={settingsStyles.row}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle} numberOfLines={1}>
            {title}
          </Text>
        </View>
        <Text style={latencyTextStyle}>{latencyText}</Text>
        <Pressable
          onPress={handleSpeedTestPress}
          disabled={speedTest.status === "running"}
          hitSlop={8}
          style={styles.speedTestButton}
          accessibilityRole="button"
          accessibilityLabel="Run speed test"
          testID={`connection-speed-test-${connection.id}`}
        >
          {speedTest.status === "running" ? (
            <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
          ) : (
            <Gauge size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
          )}
        </Pressable>
        {onRemove ? <Button
          variant="ghost"
          size="sm"
          textStyle={destructiveTextStyle}
          onPress={handlePressRemove}
        >
          Remove
        </Button> : null}
      </View>
      {isBreakdownOpen ? <SpeedTestPanel connectionId={connection.id} state={speedTest} /> : null}
    </View>
  );
}

function PairDeviceRow() {
  const { theme } = useUnistyles();
  const [isModalOpen, setIsModalOpen] = useState(false);

  const handleOpen = useCallback(() => setIsModalOpen(true), []);
  const handleClose = useCallback(() => setIsModalOpen(false), []);

  return (
    <View style={settingsStyles.card}>
      <Pressable
        style={settingsStyles.row}
        onPress={handleOpen}
        accessibilityRole="button"
        testID="host-page-pair-device-row"
      >
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>Pair a device</Text>
          <Text style={settingsStyles.rowHint}>
            Scan a QR code or copy a link to connect your phone to this host
          </Text>
        </View>
        <ChevronRight size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
      </Pressable>

      <PairDeviceModal
        visible={isModalOpen}
        onClose={handleClose}
        testID="host-page-pair-device-card"
      />
    </View>
  );
}

function RemoveHostSection({ host, onRemoved }: { host: HostProfile; onRemoved?: () => void }) {
  const { theme } = useUnistyles();
  const { removeHost } = useHostMutations();
  const [isConfirming, setIsConfirming] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);

  const destructiveTextStyle = useMemo(
    () => ({ color: theme.colors.destructive }),
    [theme.colors.destructive],
  );

  const handleOpenConfirm = useCallback(() => setIsConfirming(true), []);
  const handleCloseConfirm = useCallback(() => {
    if (isRemoving) return;
    setIsConfirming(false);
  }, [isRemoving]);
  const handleCancel = useCallback(() => setIsConfirming(false), []);
  const handleConfirmRemove = useCallback(() => {
    setIsRemoving(true);
    void removeHost(host.serverId)
      .then(() => {
        setIsConfirming(false);
        onRemoved?.();
        return;
      })
      .catch((error) => {
        console.error("[HostPage] Failed to remove host", error);
        Alert.alert("Error", "Unable to remove host");
      })
      .finally(() => setIsRemoving(false));
  }, [host.serverId, onRemoved, removeHost]);

  const removeIcon = useMemo(
    () => <Trash2 size={theme.iconSize.sm} color={theme.colors.destructive} />,
    [theme.iconSize.sm, theme.colors.destructive],
  );

  return (
    <SettingsSection title="Danger zone" testID="host-page-remove-host-card">
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>Remove host</Text>
            <Text style={settingsStyles.rowHint}>
              Removes this host and its saved connections from this device
            </Text>
          </View>
          <Button
            variant="outline"
            size="sm"
            leftIcon={removeIcon}
            textStyle={destructiveTextStyle}
            onPress={handleOpenConfirm}
            testID="host-page-remove-host-button"
          >
            Remove
          </Button>
        </View>
      </View>

      {isConfirming ? (
        <AdaptiveModalSheet
          title="Remove host"
          visible
          onClose={handleCloseConfirm}
          testID="remove-host-confirm-modal"
        >
          <Text style={styles.confirmText}>
            Remove {host.label}? This will delete its saved connections.
            {isNative && " Any unsynced ideas, drafts and cached tasks for this host will also be removed from this device."}
          </Text>
          <View style={styles.confirmActions}>
            <Button
              variant="secondary"
              size="sm"
              style={FLEX_1_STYLE}
              onPress={handleCancel}
              disabled={isRemoving}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              style={FLEX_1_STYLE}
              onPress={handleConfirmRemove}
              disabled={isRemoving}
              testID="remove-host-confirm"
            >
              Remove
            </Button>
          </View>
        </AdaptiveModalSheet>
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  identityEditButton: {
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  identityBadges: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexWrap: "wrap",
    marginBottom: theme.spacing[6],
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.full,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
  },
  statusText: {
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.normal,
  },
  badgePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface3,
    maxWidth: 200,
  },
  badgeText: {
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  errorText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.xs,
    marginBottom: theme.spacing[2],
  },
  connectionLatency: {
    fontSize: theme.fontSize.sm,
    marginRight: theme.spacing[2],
  },
  speedTestButton: {
    padding: theme.spacing[1],
    marginRight: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  confirmText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  confirmActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginTop: theme.spacing[4],
  },
  emptyCard: {
    padding: theme.spacing[4],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  renameBody: {
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  renameInput: {
    backgroundColor: theme.colors.surface0,
    color: theme.colors.foreground,
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontSize: theme.fontSize.base,
  },
  renameActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));

const FLEX_1_STYLE = { flex: 1 };
const EMPTY_CARD_STYLE = [settingsStyles.card, styles.emptyCard];
