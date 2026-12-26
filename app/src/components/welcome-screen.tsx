import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View, ScrollView } from "react-native";
import { useRouter, type Href } from "expo-router";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { QrCode, Link2, ClipboardPaste, ExternalLink, Settings } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { hostAvailability } from "@/runtime/host-recovery";
import type { HostProfile } from "@/types/host-connection";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  readLastOnline,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { AddHostModal } from "./add-host-modal";
import { PairLinkModal } from "./pair-link-modal";
import { PairWebLoginModal } from "./pair-web-login-modal";
import { Button } from "@/components/ui/button";
import { resolveAppVersion } from "@/utils/app-version";
import { formatVersionWithPrefix } from "@/desktop/updates/desktop-updates";
import { getLastNavigationRoute } from "@/stores/navigation-active-workspace-store";
import { resumeHostRoute } from "@/utils/workbench";
import { buildHostRootRoute, buildSettingsHostRoute } from "@/utils/host-routes";
import { SoloLogo } from "@/components/icons/solo-logo";
import { openExternalUrl } from "@/utils/open-external-url";
import { isWeb, isNative } from "@/constants/platform";

interface WelcomeAction {
  key: "scan-qr" | "qr-login" | "direct-connection" | "paste-pairing-link";
  label: string;
  testID: string;
  primary: boolean;
  icon: typeof QrCode;
  onPress: () => void;
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scrollView: {
    flex: 1,
  },
  container: {
    flexGrow: 1,
    padding: theme.spacing[6],
    paddingBottom: 0,
    alignItems: "center",
  },
  content: {
    width: "100%",
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xl,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  subtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  copyBlock: {
    alignItems: "center",
    gap: theme.spacing[2],
    marginBottom: theme.spacing[4],
    width: "100%",
    maxWidth: 420,
  },
  savedHost: {
    width: "100%",
    padding: theme.spacing[4],
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  hostActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: theme.spacing[2],
  },
  actionGroup: {
    gap: theme.spacing[1],
  },
  actions: {
    width: "100%",
    maxWidth: 420,
    gap: theme.spacing[3],
  },
  actionButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[4],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  actionButtonPrimary: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  actionText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  actionTextPrimary: {
    color: theme.colors.accentForeground,
  },
  setupLink: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  setupLinkText: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  versionLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    textAlign: "center",
    marginTop: theme.spacing[6],
  },
  settingsButton: {
    alignSelf: "center",
    marginTop: theme.spacing[6],
  },
}));

function useAnyHostOnline(serverIds: string[]): string | null {
  const runtime = getHostRuntimeStore();
  return useSyncExternalStore(
    (onStoreChange) => runtime.subscribeAll(onStoreChange),
    () => {
      let firstOnlineServerId: string | null = null;
      let firstOnlineAt: string | null = null;
      for (const serverId of serverIds) {
        const snapshot = runtime.getSnapshot(serverId);
        const lastOnlineAt = snapshot?.lastOnlineAt ?? null;
        if (!isHostRuntimeConnected(snapshot) || !lastOnlineAt) {
          continue;
        }
        if (!firstOnlineAt || lastOnlineAt < firstOnlineAt) {
          firstOnlineAt = lastOnlineAt;
          firstOnlineServerId = serverId;
        }
      }
      return firstOnlineServerId;
    },
    () => {
      let firstOnlineServerId: string | null = null;
      let firstOnlineAt: string | null = null;
      for (const serverId of serverIds) {
        const snapshot = runtime.getSnapshot(serverId);
        const lastOnlineAt = snapshot?.lastOnlineAt ?? null;
        if (!isHostRuntimeConnected(snapshot) || !lastOnlineAt) {
          continue;
        }
        if (!firstOnlineAt || lastOnlineAt < firstOnlineAt) {
          firstOnlineAt = lastOnlineAt;
          firstOnlineServerId = serverId;
        }
      }
      return firstOnlineServerId;
    },
  );
}

function SavedHost({ host }: { host: HostProfile }) {
  const router = useRouter();
  const snapshot = useHostRuntimeSnapshot(host.serverId);
  const [retrying, setRetrying] = useState(false);
  const [lastOnline, setLastOnline] = useState<string | null>(null);
  const [retryFailed, setRetryFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void readLastOnline(host.serverId).then((date) => {
      if (active) setLastOnline(date);
    });
    return () => {
      active = false;
    };
  }, [host.serverId]);

  const retry = useCallback(async () => {
    setRetrying(true);
    setRetryFailed(false);
    try {
      await getHostRuntimeStore().retryConnection(host.serverId);
    } catch {
      setRetryFailed(true);
    } finally {
      setRetrying(false);
    }
  }, [host.serverId]);

  const settings = useCallback(
    () => router.push(buildSettingsHostRoute(host.serverId)),
    [host.serverId, router],
  );
  const connecting = !retryFailed && hostAvailability(snapshot) !== "offline";
  const hasRelay = host.connections.some((c) => c.type === "relay");
  const types = Array.from(
    new Set(host.connections.map((c) => (c.type === "relay" ? "Relay" : "Direct"))),
  ).join(" + ");
  return (
    <View style={styles.savedHost} testID="welcome-saved-host">
      <Text style={styles.title} numberOfLines={1}>
        {host.label}
      </Text>
      <Text style={styles.subtitle} accessibilityLiveRegion="polite">
        {retrying || connecting ? "Connecting…" : "Offline"} · {types || "No connection configured"}
      </Text>
      {lastOnline ? (
        <Text style={styles.subtitle}>Last online {new Date(lastOnline).toLocaleString()}</Text>
      ) : null}
      <Text style={styles.subtitle}>
        {hasRelay
          ? "Check internet access and that Solo is running on your computer."
          : "Check that Solo is running and this device can reach the host address."}
      </Text>
      <View style={styles.hostActions}>
        <Button onPress={retry} variant="default" disabled={retrying} testID="welcome-retry">
          {retrying ? "Retrying…" : "Retry"}
        </Button>
        <Button onPress={settings} variant="outline">
          Host settings
        </Button>
      </View>
    </View>
  );
}

export interface WelcomeScreenProps {
  isFocused: boolean;
  onHostAdded?: (profile: HostProfile) => void;
}

export function WelcomeScreen({ onHostAdded, isFocused }: WelcomeScreenProps) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const appVersion = resolveAppVersion();
  const appVersionText = formatVersionWithPrefix(appVersion);
  const [isDirectOpen, setIsDirectOpen] = useState(false);
  const [isPasteLinkOpen, setIsPasteLinkOpen] = useState(false);
  const [isQrLoginOpen, setIsQrLoginOpen] = useState(false);
  const hosts = useHosts();
  const anyOnlineServerId = useAnyHostOnline(hosts.map((h) => h.serverId));

  const [showOtherHosts, setShowOtherHosts] = useState(false);
  const isPairing = isDirectOpen || isPasteLinkOpen || isQrLoginOpen;
  useEffect(() => {
    if (!isFocused || isPairing || !anyOnlineServerId) return;
    router.replace(resumeHostRoute(anyOnlineServerId, getLastNavigationRoute()) as Href);
  }, [anyOnlineServerId, isFocused, isPairing, router]);

  const switchHost = useCallback(() => setShowOtherHosts(true), []);

  const finishOnboarding = useCallback(
    (serverId: string) => {
      router.replace(buildHostRootRoute(serverId));
    },
    [router],
  );

  const handleOpenSoloSite = useCallback(() => {
    void openExternalUrl("https://solo.sh");
  }, []);

  const handleOpenSettings = useCallback(() => {
    router.push("/settings");
  }, [router]);

  const handleOpenDirect = useCallback(() => setIsDirectOpen(true), []);
  const handleCloseDirect = useCallback(() => setIsDirectOpen(false), []);
  const handleOpenPasteLink = useCallback(() => setIsPasteLinkOpen(true), []);
  const handleClosePasteLink = useCallback(() => setIsPasteLinkOpen(false), []);
  const handleOpenQrLogin = useCallback(() => setIsQrLoginOpen(true), []);
  const handleCloseQrLogin = useCallback(() => setIsQrLoginOpen(false), []);
  const handleQrLoginPaired = useCallback(
    (serverId: string) => {
      setIsQrLoginOpen(false);
      finishOnboarding(serverId);
    },
    [finishOnboarding],
  );
  const handleScanQr = useCallback(() => {
    router.push("/pair-scan?source=onboarding");
  }, [router]);

  const handleHostSaved = useCallback(
    ({ profile, serverId }: { profile: HostProfile; serverId: string }) => {
      onHostAdded?.(profile);
      finishOnboarding(serverId);
    },
    [onHostAdded, finishOnboarding],
  );

  const isConnectingToSavedHosts = hosts.length > 0 && !anyOnlineServerId;
  const direct: WelcomeAction = {
    key: "direct-connection",
    label: "Direct connection",
    testID: "welcome-direct-connection",
    primary: false,
    icon: Link2,
    onPress: handleOpenDirect,
  };
  const link: WelcomeAction = {
    key: "paste-pairing-link",
    label: "Paste pairing link",
    testID: "welcome-paste-pairing-link",
    primary: isWeb && !isConnectingToSavedHosts,
    icon: ClipboardPaste,
    onPress: handleOpenPasteLink,
  };
  const actions: WelcomeAction[] = isWeb ? [
    link,
    {
      key: "qr-login",
      label: "Sign in with QR code",
      testID: "welcome-qr-login",
      primary: false,
      icon: QrCode,
      onPress: handleOpenQrLogin,
    },
    direct,
  ] : [
    {
      key: "scan-qr",
      label: "Scan QR code",
      testID: "welcome-scan-qr",
      primary: !isConnectingToSavedHosts,
      icon: QrCode,
      onPress: handleScanQr,
    },
    link,
    direct,
  ];

  const scrollContentContainerStyle = useMemo(
    () => [styles.container, { paddingBottom: theme.spacing[6] + insets.bottom }],
    [theme.spacing, insets.bottom],
  );

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={scrollContentContainerStyle}
        showsVerticalScrollIndicator={false}
        testID="welcome-screen"
      >
        <View style={styles.content}>
          <SoloLogo size={96} />
          <View style={styles.copyBlock}>
            {isConnectingToSavedHosts ? (
              <>
                {hosts.slice(0, showOtherHosts ? hosts.length : 1).map((host) => (
                  <SavedHost key={host.serverId} host={host} />
                ))}
                {hosts.length > 1 && !showOtherHosts ? (
                  <Button variant="ghost" onPress={switchHost}>
                    Switch host
                  </Button>
                ) : null}
                <Text style={styles.subtitle}>Or connect another computer</Text>
              </>
            ) : (
              <>
                <Text style={styles.title}>Welcome to Solo</Text>
                <Text style={styles.subtitle}>Connect your computer to start an agent</Text>
                {isNative ? (
                  <Pressable style={styles.setupLink} onPress={handleOpenSoloSite}>
                    <Text style={styles.setupLinkText}>solo.sh</Text>
                    <ExternalLink size={14} color={theme.colors.accent} />
                  </Pressable>
                ) : null}
              </>
            )}
          </View>

          <View style={styles.actions}>
            {actions.map((action) => (
              <WelcomeActionButton key={action.key} action={action} />
            ))}
          </View>

          <Button
            variant="ghost"
            size="sm"
            leftIcon={Settings}
            onPress={handleOpenSettings}
            style={styles.settingsButton}
            testID="welcome-open-settings"
          >
            Settings
          </Button>
        </View>
        <Text style={styles.versionLabel}>{appVersionText}</Text>

        <AddHostModal
          visible={isDirectOpen}
          onClose={handleCloseDirect}
          onSaved={handleHostSaved}
        />

        <PairLinkModal
          visible={isPasteLinkOpen}
          onClose={handleClosePasteLink}
          onSaved={handleHostSaved}
        />

        {isWeb ? (
          <PairWebLoginModal
            visible={isQrLoginOpen}
            onClose={handleCloseQrLogin}
            onPaired={handleQrLoginPaired}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

interface WelcomeActionButtonProps {
  action: WelcomeAction;
}

function WelcomeActionButton({ action }: WelcomeActionButtonProps) {
  const { theme } = useUnistyles();
  const Icon = action.icon;
  const buttonStyle = useMemo(
    () => [styles.actionButton, action.primary ? styles.actionButtonPrimary : null],
    [action.primary],
  );
  const textStyle = useMemo(
    () => [styles.actionText, action.primary ? styles.actionTextPrimary : null],
    [action.primary],
  );
  const hints = {
    "qr-login": "Use a phone already paired through Solo Relay to scan this browser’s code.",
    "scan-qr": "On your computer, run solo-cli daemon pair to show a QR code.",
    "direct-connection": "Use a reachable host and port on a trusted network.",
    "paste-pairing-link": "On your computer, run solo-cli daemon pair and copy the link.",
  };
  return (
    <View style={styles.actionGroup}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={hints[action.key]}
        style={buttonStyle}
        onPress={action.onPress}
        testID={action.testID}
      >
        <Icon
          size={18}
          color={action.primary ? theme.colors.accentForeground : theme.colors.foreground}
        />
        <Text style={textStyle}>{action.label}</Text>
      </Pressable>
      <Text style={styles.subtitle}>{hints[action.key]}</Text>
    </View>
  );
}
