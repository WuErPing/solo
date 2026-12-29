import "@/styles/unistyles";
import { PortalProvider } from "@gorhom/portal";
import { QueryClientProvider } from "@tanstack/react-query";
import { IdeaSync } from "@/screens/ideas/idea-sync";
import * as Linking from "expo-linking";
import * as Notifications from "@/utils/notifications";
import {
  Stack,
  useGlobalSearchParams,
  useNavigationContainerRef,
  usePathname,
  useRouter,
} from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { StatusBar, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView as _GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { Extrapolation, interpolate, runOnJS, useSharedValue } from "react-native-reanimated";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { UnistylesRuntime, useUnistyles } from "react-native-unistyles";
import { CommandCenter } from "@/components/command-center";
import { WorktreeSetupCalloutSource } from "@/components/worktree-setup-callout-source";
import { DownloadToast } from "@/components/download-toast";
import { ErrorBoundary } from "@/components/error-boundary";
import { KeyboardShortcutsDialog } from "@/components/keyboard-shortcuts-dialog";
import { LeftSidebar } from "@/components/left-sidebar";
import { ProjectPickerModal } from "@/components/project-picker-modal";
import { WorkspaceSetupDialog } from "@/components/workspace-setup-dialog";
import { WorkspaceShortcutTargetsSubscriber } from "@/components/workspace-shortcut-targets-subscriber";
import { getIsElectronRuntime, useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import {
  HorizontalScrollProvider,
  useHorizontalScrollOptional,
} from "@/contexts/horizontal-scroll-context";
import { SessionProvider } from "@/contexts/session-context";
import {
  SidebarAnimationProvider,
  useSidebarAnimation,
} from "@/contexts/sidebar-animation-context";
import { SidebarCalloutProvider } from "@/contexts/sidebar-callout-context";
import { ToastProvider } from "@/contexts/toast-context";
import { initializeHostRuntime, type StartupNavigationContext, type StartupNavigationTarget } from "@/runtime/host-runtime-bootstrap";
import { shouldUseDesktopDaemon } from "@/desktop/daemon/desktop-daemon";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { updateDesktopWindowControls } from "@/desktop/electron/window";
import { getDesktopHost } from "@/desktop/host";
import { UpdateCalloutSource } from "@/desktop/updates/update-callout-source";
import { useActiveWorktreeNewAction } from "@/hooks/use-active-worktree-new-action";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useFaviconStatus } from "@/hooks/use-favicon-status";
import { useForegroundReconnect } from "@/hooks/use-foreground-reconnect";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useOpenProject } from "@/hooks/use-open-project";
import { loadSettingsFromStorage, useAppSettings } from "@/hooks/use-settings";
import { useStableEvent } from "@/hooks/use-stable-event";
import { navigateToWorkspace } from "@/hooks/use-workspace-navigation";
import { keyboardActionDispatcher } from "@/keyboard/keyboard-action-dispatcher";
import { polyfillCrypto } from "@/polyfills/crypto";
import { queryClient } from "@/query/query-client";
import {
  getHostRuntimeStore,
  useHostMutations,
  useHostRuntimeClient,
  useHosts,
} from "@/runtime/host-runtime";
import {
  addBrowserActiveWorkspaceLocationListener,
  getLastNavigationRoute,
  hydrateLastNavigationRoute,
  syncNavigationActiveWorkspace,
} from "@/stores/navigation-active-workspace-store";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { THEME_TO_UNISTYLES, type ThemeName } from "@/styles/theme";
import type { HostProfile } from "@/types/host-connection";
import { resolveActiveHost } from "@/utils/active-host";
import { toggleDesktopSidebarsWithCheckoutIntent } from "@/utils/desktop-sidebar-toggle";
import {
  buildHostRootRoute,
  mapPathnameToServer,
  parseHostAgentRouteFromPathname,
  parseServerIdFromPathname,
  parseWorkspaceOpenIntent,
} from "@/utils/host-routes";
import { usePermissionTarget } from "@/stores/permission-target-store";
import { buildNotificationRoute, resolveNotificationTarget } from "@/utils/notification-routing";
import {
  ensureOsNotificationPermission,
  WEB_NOTIFICATION_CLICK_EVENT,
  type WebNotificationClickDetail,
} from "@/utils/os-notifications";
import { resolveWorkspaceIdByExecutionDirectory } from "@/utils/workspace-execution";
import { prepareWorkspaceTab } from "@/utils/workspace-navigation";

const GestureHandlerRootView = _GestureHandlerRootView as React.ComponentType<React.PropsWithChildren<{ style?: any }>>;

polyfillCrypto();

export interface HostRuntimeBootstrapState {
  phase: "starting-daemon" | "connecting" | "online" | "error";
  error: string | null;
  retry: () => void;
  startupNavigation: HostRuntimeStartupNavigation | null;
}

const HostRuntimeBootstrapContext = createContext<HostRuntimeBootstrapState>({
  phase: "starting-daemon",
  error: null,
  retry: () => {},
  startupNavigation: null,
});

export interface HostRuntimeStartupNavigation {
  target: StartupNavigationTarget;
  lastRoute: string | null;
  hasHosts?: boolean;
}

function PushNotificationRouter() {
  const router = useRouter();
  const pathname = usePathname();
  const lastHandledIdRef = useRef<string | null>(null);
  const ready = useStoreReady();
  const hosts = useHosts();
  const pending = useRef<Record<string, unknown> | null>(null);
  const flushNotification = useStableEvent(() => {
    // The index route restores the last visited workspace. Wait until its
    // redirect has settled so it cannot overwrite a cold-start notification.
    if (!ready || !pathname || pathname === "/" || !pending.current) return;
    const data = pending.current;
    pending.current = null;
    const target = resolveNotificationTarget(data);
    const serverId = target.serverId;
    const agentId = target.agentId;
    if (!serverId || !hosts.some((host) => host.serverId === serverId)) {
      usePermissionTarget.setState({ target: null });
      router.navigate("/dashboard");
      return;
    }
    const requestId = typeof data.requestId === "string" ? data.requestId.trim() : "";
    usePermissionTarget.setState({
      target: agentId && requestId ? { serverId, agentId, requestId } : null,
    });
    if (agentId) {
      const session = useSessionStore.getState().sessions[serverId];
      if (!session?.client?.isConnected) {
        router.navigate(buildNotificationRoute({ serverId, agentId }));
        return;
      }
      const agent = session.agents.get(agentId);
      const workspaceId =
        (target.workspaceId && session.workspaces.has(target.workspaceId) ? target.workspaceId : null) ??
        resolveWorkspaceIdByExecutionDirectory({
          workspaces: session?.workspaces.values(),
          workspaceDirectory: agent?.cwd,
        });

      if (workspaceId) {
        prepareWorkspaceTab({
          serverId,
          workspaceId,
          target: { kind: "agent", agentId },
          pin: true,
        });
        navigateToWorkspace(serverId, workspaceId, { currentPathname: pathname });
        return;
      }
    }

    router.navigate(buildNotificationRoute({ serverId, agentId }));
  });

  const openNotification = useStableEvent((data: Record<string, unknown> | undefined) => {
    if (data?.soloLocalTest === true) return;
    pending.current = data ?? {};
    flushNotification();
  });
  useEffect(() => {
    flushNotification();
  }, [flushNotification, ready, pathname, hosts]);

  useEffect(() => {
    if (isWeb) {
      let removeDesktopNotificationListener: (() => void) | null = null;
      let cancelled = false;

      if (getIsElectronRuntime()) {
        void ensureOsNotificationPermission();

        const unlistenResult = getDesktopHost()?.events?.on?.(
          "notification-click",
          (payload: unknown) => {
            const data =
              typeof payload === "object" &&
              payload !== null &&
              "data" in payload &&
              typeof (payload as { data?: unknown }).data === "object" &&
              (payload as { data?: unknown }).data !== null
                ? (payload as { data: Record<string, unknown> }).data
                : undefined;
            openNotification(data);
          },
        );

        void Promise.resolve(unlistenResult).then((unlisten) => {
          if (typeof unlisten !== "function") {
            return;
          }
          if (cancelled) {
            unlisten();
            return;
          }
          removeDesktopNotificationListener = unlisten;
          return;
        });
      }

      const openFromWebClick = (event: Event) => {
        const customEvent = event as CustomEvent<WebNotificationClickDetail>;
        event.preventDefault();
        openNotification(customEvent.detail?.data);
      };

      window.addEventListener(WEB_NOTIFICATION_CLICK_EVENT, openFromWebClick as EventListener);

      return () => {
        cancelled = true;
        removeDesktopNotificationListener?.();
        window.removeEventListener(WEB_NOTIFICATION_CLICK_EVENT, openFromWebClick as EventListener);
      };
    }

    Notifications.setNotificationHandler({
      handleNotification: async ({ request }) => ({
        shouldShowAlert: request.content.data?.soloLocalTest === true,
        shouldShowBanner: request.content.data?.soloLocalTest === true,
        shouldShowList: request.content.data?.soloLocalTest === true,
        shouldPlaySound: request.content.data?.soloLocalTest === true,
        shouldSetBadge: false,
      }),
    });

    const openFromResponse = (response: Notifications.NotificationResponse) => {
      const identifier = response.notification.request.identifier;
      if (lastHandledIdRef.current === identifier) {
        return;
      }
      lastHandledIdRef.current = identifier;

      const data = response.notification.request.content.data as
        | Record<string, unknown>
        | undefined;
      openNotification(data);
      void Notifications.clearLastNotificationResponseAsync().catch(() => {});
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(openFromResponse);

    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (response && !lastHandledIdRef.current) {
        openFromResponse(response);
      }
      return;
    }).catch(() => {});

    return () => {
      subscription.remove();
    };
  }, [openNotification]);

  return null;
}

function ManagedDaemonSession({ daemon }: { daemon: HostProfile }) {
  const client = useHostRuntimeClient(daemon.serverId);

  if (!client) {
    return null;
  }

  return (
    <SessionProvider key={daemon.serverId} serverId={daemon.serverId} client={client}>
      {null}
    </SessionProvider>
  );
}

function HostSessionManager() {
  const hosts = useHosts();

  if (hosts.length === 0) {
    return null;
  }

  return (
    <>
      {hosts.map((daemon) => (
        <ManagedDaemonSession key={daemon.serverId} daemon={daemon} />
      ))}
    </>
  );
}

function HostRuntimeBootstrapProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<HostRuntimeBootstrapState["phase"]>(() =>
    getHostRuntimeStore().getEarliestOnlineHostServerId() !== null ? "online" : "starting-daemon",
  );
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [startupNavigation, setStartupNavigation] = useState<HostRuntimeStartupNavigation | null>(
    null,
  );
  const retry = useCallback(() => {
    setPhase("starting-daemon");
    setError(null);
    setStartupNavigation(null);
    setRetryToken((current) => current + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let startupLastRoute: string | null = null;
    const abortController = new AbortController();
    const shouldManageDesktop = shouldUseDesktopDaemon();
    const store = getHostRuntimeStore();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initialization: reset navigation state before async startup
    setStartupNavigation(null);

    const loadStartupNavigationContext = async (): Promise<StartupNavigationContext> => {
      await hydrateLastNavigationRoute();
      startupLastRoute = getLastNavigationRoute();
      return {
        lastRoute: startupLastRoute,
        preferredServerId: startupLastRoute ? parseServerIdFromPathname(startupLastRoute) : null,
      };
    };

    void initializeHostRuntime({
      shouldManageDesktop,
      loadSettings: loadSettingsFromStorage,
      loadStartupNavigationContext,
      store,
      setPhase,
      setError,
      isCancelled: () => cancelled,
      signal: abortController.signal,
    })
      .then((target) => {
        if (cancelled) {
          return undefined;
        }
        setStartupNavigation({
          target,
          lastRoute: startupLastRoute,
          hasHosts: store.getHosts().length > 0,
        });
        return undefined;
      })
      .catch((bootstrapError) => {
        console.error("[HostRuntime] Failed to initialize store", bootstrapError);
        if (cancelled) {
          return;
        }
        if (shouldManageDesktop) {
          setPhase("error");
          setError(
            bootstrapError instanceof Error ? bootstrapError.message : String(bootstrapError),
          );
          return;
        }
        setPhase("online");
        setError(null);
        setStartupNavigation({
          target: null,
          lastRoute: startupLastRoute,
          hasHosts: store.getHosts().length > 0,
        });
      });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [retryToken]);

  const state = useMemo<HostRuntimeBootstrapState>(
    () => ({
      phase,
      error,
      retry,
      startupNavigation,
    }),
    [error, phase, retry, startupNavigation],
  );

  return (
    <HostRuntimeBootstrapContext.Provider value={state}>
      {children}
    </HostRuntimeBootstrapContext.Provider>
  );
}

export function useStoreReady(): boolean {
  return useContext(HostRuntimeBootstrapContext).phase === "online";
}

export function useHostRuntimeBootstrapState(): HostRuntimeBootstrapState {
  return useContext(HostRuntimeBootstrapContext);
}

function QueryProvider({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const rowStyle = { flex: 1, flexDirection: "row" } as const;
const flexStyle = { flex: 1 } as const;

interface AppContainerProps {
  children: ReactNode;
  selectedAgentId?: string;
  chromeEnabled?: boolean;
}

const THEME_CYCLE_ORDER: ThemeName[] = ["dark", "zinc", "midnight", "claude", "ghostty", "light"];

function AppContainer({
  children,
  selectedAgentId,
  chromeEnabled: chromeEnabledOverride,
}: AppContainerProps) {
  const { theme } = useUnistyles();
  const daemons = useHosts();
  const { settings, updateSettings } = useAppSettings();
  const toggleMobileAgentList = usePanelStore((state) => state.toggleMobileAgentList);
  const toggleDesktopAgentList = usePanelStore((state) => state.toggleDesktopAgentList);
  const openDesktopAgentList = usePanelStore((state) => state.openDesktopAgentList);
  const closeDesktopAgentList = usePanelStore((state) => state.closeDesktopAgentList);
  const closeDesktopFileExplorer = usePanelStore((state) => state.closeDesktopFileExplorer);
  const toggleFocusMode = usePanelStore((state) => state.toggleFocusMode);
  const isFocusModeEnabled = usePanelStore((state) => state.desktop.focusModeEnabled);

  const cycleTheme = useCallback(() => {
    const currentIndex = THEME_CYCLE_ORDER.indexOf(settings.theme as ThemeName);
    const nextIndex = (currentIndex + 1) % THEME_CYCLE_ORDER.length;
    void updateSettings({ theme: THEME_CYCLE_ORDER[nextIndex]! });
  }, [settings.theme, updateSettings]);

  const isCompactLayout = useIsCompactFormFactor();
  const chromeEnabled = chromeEnabledOverride ?? daemons.length > 0;
  const pathname = usePathname();
  const activeServerId = useMemo(
    () => resolveActiveHost({ hosts: daemons, pathname })?.serverId ?? null,
    [daemons, pathname],
  );
  const toggleAgentList = isCompactLayout ? toggleMobileAgentList : toggleDesktopAgentList;
  const toggleDesktopSidebars = useCallback(() => {
    const { desktop } = usePanelStore.getState();
    toggleDesktopSidebarsWithCheckoutIntent({
      isAgentListOpen: desktop.agentListOpen,
      isFileExplorerOpen: desktop.fileExplorerOpen,
      openAgentList: openDesktopAgentList,
      closeAgentList: closeDesktopAgentList,
      closeFileExplorer: closeDesktopFileExplorer,
      toggleFocusedFileExplorer: () => {
        keyboardActionDispatcher.dispatch({
          id: "sidebar.toggle.right",
          scope: "sidebar",
        });
        return true;
      },
    });
  }, [closeDesktopAgentList, closeDesktopFileExplorer, openDesktopAgentList]);
  // TODO: stop matching pathname here as a branch. `chromeEnabled` should not
  // conflate workspace/project-specific chrome (sidebar, mobile gesture) with
  // global concerns like keyboard shortcuts. Split those out so settings (and
  // other non-workspace routes) don't need a special-case to keep shortcuts alive.
  const keyboardShortcutsEnabled = chromeEnabled || pathname.startsWith("/settings");

  useKeyboardShortcuts({
    enabled: keyboardShortcutsEnabled,
    isMobile: isCompactLayout,
    toggleAgentList,
    toggleBothSidebars: toggleDesktopSidebars,
    toggleFocusMode,
    cycleTheme,
  });

  useActiveWorktreeNewAction();

  const containerStyle = useMemo(
    () => ({ flex: 1 as const, backgroundColor: theme.colors.surface0 }),
    [theme.colors.surface0],
  );

  const content = (
    <View style={containerStyle}>
      <View style={rowStyle}>
        {!isCompactLayout && chromeEnabled && !isFocusModeEnabled && (
          <LeftSidebar selectedAgentId={selectedAgentId} />
        )}
        <View style={flexStyle}>{children}</View>
      </View>
      {isCompactLayout && chromeEnabled && <LeftSidebar selectedAgentId={selectedAgentId} />}
      <DownloadToast />
      <UpdateCalloutSource />
      <WorktreeSetupCalloutSource />
      <CommandCenter />
      <ProjectPickerModal />
      <WorkspaceShortcutTargetsSubscriber
        enabled={keyboardShortcutsEnabled}
        serverId={activeServerId}
      />
      <WorkspaceSetupDialog />
      <KeyboardShortcutsDialog />
    </View>
  );

  // Keep the navigation stack mounted across size changes. On wide screens the
  // drawer gesture is disabled and the desktop sidebar handles navigation.
  return (
    <MobileGestureWrapper chromeEnabled={isCompactLayout && chromeEnabled}>
      {content}
    </MobileGestureWrapper>
  );
}

function MobileGestureWrapper({
  children,
  chromeEnabled,
}: {
  children: ReactNode;
  chromeEnabled: boolean;
}) {
  const mobileView = usePanelStore((state) => state.mobileView);
  const showMobileAgentList = usePanelStore((state) => state.showMobileAgentList);
  const horizontalScroll = useHorizontalScrollOptional();
  const {
    translateX,
    backdropOpacity,
    windowWidth,
    animateToOpen,
    animateToClose,
    isGesturing,
    gestureAnimatingRef,
    openGestureRef,
  } = useSidebarAnimation();
  const touchStartX = useSharedValue(0);
  const touchStartY = useSharedValue(0);
  const openGestureEnabled = chromeEnabled && mobileView === "agent";

  const handleGestureOpen = useCallback(() => {
    gestureAnimatingRef.current = true;
    showMobileAgentList();
  }, [showMobileAgentList, gestureAnimatingRef]);

  const openGesture = useMemo(
    () =>
      Gesture.Pan()
        .withRef(openGestureRef)
        .enabled(openGestureEnabled)
        .manualActivation(true)
        .onTouchesDown((event) => {
          const touch = event.changedTouches[0];
          if (touch) {
            touchStartX.value = touch.absoluteX;
            touchStartY.value = touch.absoluteY;
          }
        })
        .onTouchesMove((event, stateManager) => {
          const touch = event.changedTouches[0];
          if (!touch || event.numberOfTouches !== 1) {
            stateManager.fail();
            return;
          }

          const deltaX = touch.absoluteX - touchStartX.value;
          const deltaY = touch.absoluteY - touchStartY.value;
          const absDeltaX = Math.abs(deltaX);
          const absDeltaY = Math.abs(deltaY);

          // Fail quickly on clearly vertical intent so content scrolling is never hijacked.
          if (absDeltaY > 10 && absDeltaY > absDeltaX) {
            stateManager.fail();
            return;
          }

          if (horizontalScroll?.isAnyScrolledRight.value) {
            stateManager.fail();
            return;
          }

          // Activate only on intentional rightward movement.
          if (deltaX > 15 && absDeltaX > absDeltaY) {
            stateManager.activate();
          }
        })
        .onStart(() => {
          isGesturing.value = true;
        })
        .onUpdate((event) => {
          const newTranslateX = Math.min(0, -windowWidth + event.translationX);
          translateX.value = newTranslateX;
          backdropOpacity.value = interpolate(
            newTranslateX,
            [-windowWidth, 0],
            [0, 1],
            Extrapolation.CLAMP,
          );
        })
        // eslint-disable-next-line react-hooks/refs -- Reanimated gesture callback accessing shared values, not React refs
        .onEnd((event) => {
          isGesturing.value = false;
          const shouldOpen = event.translationX > windowWidth / 3 || event.velocityX > 500;
          if (shouldOpen) {
            animateToOpen();
            runOnJS(handleGestureOpen)();
          } else {
            animateToClose();
          }
        })
        .onFinalize(() => {
          isGesturing.value = false;
        }),
    [
      openGestureEnabled,
      windowWidth,
      translateX,
      backdropOpacity,
      animateToOpen,
      animateToClose,
      handleGestureOpen,
      isGesturing,
      openGestureRef,
      horizontalScroll?.isAnyScrolledRight,
      touchStartX,
      touchStartY,
    ],
  );

  return (
    <GestureDetector gesture={openGesture} touchAction="pan-y">
      {children}
    </GestureDetector>
  );
}

function ProvidersWrapper({ children }: { children: ReactNode }) {
  const { settings, isLoading: settingsLoading } = useAppSettings();
  const { upsertConnectionFromOfferUrl } = useHostMutations();
  const systemColorScheme = useColorScheme();
  const { theme } = useUnistyles();
  const resolvedTheme = settings.theme === "auto" ? (systemColorScheme ?? "light") : settings.theme;

  // Apply theme setting on mount and when it changes
  useEffect(() => {
    if (settingsLoading) return;
    if (settings.theme === "auto") {
      UnistylesRuntime.setAdaptiveThemes(true);
    } else {
      UnistylesRuntime.setAdaptiveThemes(false);
      UnistylesRuntime.setTheme(THEME_TO_UNISTYLES[settings.theme]);
    }
  }, [settingsLoading, settings.theme]);

  useEffect(() => {
    if (settingsLoading || isNative) {
      return;
    }

    void updateDesktopWindowControls({
      backgroundColor: theme.colors.surface0,
      foregroundColor: theme.colors.foreground,
    }).catch((error) => {
      console.warn("[DesktopWindow] Failed to update window controls overlay", error);
    });
  }, [settingsLoading, resolvedTheme, theme.colors.foreground, theme.colors.surface0]);

  return (
    <>
      <OfferLinkListener upsertDaemonFromOfferUrl={upsertConnectionFromOfferUrl} />
      <HostSessionManager />
      <FaviconStatusSync />
      {children}
    </>
  );
}

function OfferLinkListener({
  upsertDaemonFromOfferUrl,
}: {
  upsertDaemonFromOfferUrl: (offerUrlOrFragment: string) => Promise<unknown>;
}) {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    const handleUrl = (url: string | null) => {
      if (!url) return;
      if (!url.includes("#offer=")) return;
      void upsertDaemonFromOfferUrl(url)
        .then((profile) => {
          if (cancelled) return;
          const serverId = (profile as { serverId?: unknown } | null)?.serverId;
          if (typeof serverId !== "string" || !serverId) return;
          router.replace(buildHostRootRoute(serverId));
          return;
        })
        .catch((error) => {
          if (cancelled) return;
          console.warn("[Linking] Failed to import pairing offer", error);
        });
    };

    void Linking.getInitialURL()
      .then(handleUrl)
      .catch(() => undefined);

    const subscription = Linking.addEventListener("url", (event) => {
      handleUrl(event.url);
    });

    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [router, upsertDaemonFromOfferUrl]);

  return null;
}

interface OpenProjectEventPayload {
  path?: unknown;
}

function OpenProjectListener() {
  const hosts = useHosts();
  const serverId = hosts[0]?.serverId ?? null;
  const client = useHostRuntimeClient(serverId ?? "");
  const openProject = useOpenProject(serverId);
  const pendingPathRef = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const maybeOpenProject = (inputPath: string) => {
      const nextPath = inputPath.trim();
      if (!nextPath) {
        return;
      }

      pendingPathRef.current = nextPath;

      if (!serverId || !client) {
        return;
      }

      const pathToOpen = pendingPathRef.current;
      pendingPathRef.current = null;
      if (!pathToOpen) {
        return;
      }

      void openProject(pathToOpen).catch(() => undefined);
    };

    // Pull any path that was passed on cold start (before the listener existed).
    // Store in the ref even if this effect instance is disposed — the next
    // effect run picks it up via maybeOpenProject(pendingPathRef.current).
    void getDesktopHost()
      ?.getPendingOpenProject?.()
      ?.then((pending) => {
        if (pending) {
          pendingPathRef.current = pending;
        }
        if (!disposed && pending) {
          maybeOpenProject(pending);
        }
        return;
      })
      .catch(() => undefined);

    // Listen for hot-start paths relayed via the second-instance event.
    void listenToDesktopEvent<OpenProjectEventPayload>("open-project", (payload) => {
      if (disposed) {
        return;
      }
      const nextPath = typeof payload?.path === "string" ? payload.path.trim() : "";
      maybeOpenProject(nextPath);
    })
      .then((dispose) => {
        if (disposed) {
          dispose();
          return;
        }
        unlisten = dispose;
        return;
      })
      .catch(() => undefined);

    maybeOpenProject(pendingPathRef.current ?? "");

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [client, openProject, serverId]);

  return null;
}

function AppWithSidebar({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useGlobalSearchParams<{ open?: string | string[] }>();
  const hosts = useHosts();
  const storeReady = useStoreReady();
  const activeServerId = useMemo(() => parseServerIdFromPathname(pathname), [pathname]);
  const shouldShowAppChrome =
    storeReady && activeServerId !== null && hosts.some((host) => host.serverId === activeServerId);

  useEffect(() => {
    if (!activeServerId || hosts.length === 0) {
      return;
    }
    if (hosts.some((host) => host.serverId === activeServerId)) {
      return;
    }
    router.replace(mapPathnameToServer(pathname, hosts[0]!.serverId));
  }, [activeServerId, hosts, pathname, router]);

  // Parse selectedAgentKey directly from pathname
  // useLocalSearchParams doesn't update when navigating between same-pattern routes
  const selectedAgentKey = useMemo(() => {
    const workspaceMatch = pathname.match(/^\/h\/([^/]+)\/workspace\/[^/]+(?:\/|$)/);
    const workspaceServerId = workspaceMatch?.[1]?.trim() ?? "";
    const openValue = Array.isArray(params.open) ? params.open[0] : params.open;
    const openIntent = parseWorkspaceOpenIntent(openValue);
    if (workspaceServerId && openIntent?.kind === "agent") {
      const agentId = openIntent.agentId.trim();
      return agentId ? `${workspaceServerId}:${agentId}` : undefined;
    }

    const match = parseHostAgentRouteFromPathname(pathname);
    return match ? `${match.serverId}:${match.agentId}` : undefined;
  }, [params.open, pathname]);

  return (
    <AppContainer
      selectedAgentId={shouldShowAppChrome ? selectedAgentKey : undefined}
      chromeEnabled={shouldShowAppChrome}
    >
      {children}
    </AppContainer>
  );
}

function FaviconStatusSync() {
  useFaviconStatus();
  return null;
}

const AGENT_SCREEN_OPTIONS = { gestureEnabled: false };

function RootStack() {
  const storeReady = useStoreReady();
  const { theme } = useUnistyles();
  const stackScreenOptions = useMemo(
    () => ({
      headerShown: false,
      freezeOnBlur: isNative,
      animation: "none" as const,
      contentStyle: {
        backgroundColor: theme.colors.surface0,
      },
    }),
    [theme.colors.surface0],
  );
  return (
    <Stack screenOptions={stackScreenOptions}>
      <Stack.Screen name="index" />
      <Stack.Protected guard={storeReady}>
        <Stack.Screen name="home" />
        <Stack.Screen name="welcome" />
        <Stack.Screen name="settings/index" />
        <Stack.Screen name="settings/[section]" />
        <Stack.Screen name="settings/projects/index" />
        <Stack.Screen name="settings/projects/[projectKey]" />
        <Stack.Screen name="pair-scan" />
      </Stack.Protected>
      {/*
        Do not add getId or dangerouslySingular back to the workspace route.
        Expo Router maps dangerouslySingular to React Navigation getId, and
        getId repeatedly breaks Android native-stack/Fabric by reordering an
        already-mounted workspace screen. Keep workspace identity/retention
        outside this route-level native-stack API.
      */}
      <Stack.Screen name="h/[serverId]/workspace/[workspaceId]" />
      <Stack.Screen name="h/[serverId]/agent/[agentId]" options={AGENT_SCREEN_OPTIONS} />
      <Stack.Screen name="h/[serverId]/index" />
      <Stack.Screen name="h/[serverId]/sessions" />
      <Stack.Screen name="h/[serverId]/dashboard" />
      <Stack.Screen name="h/[serverId]/tmux-dashboard" />
      <Stack.Screen name="ideas" />
      <Stack.Screen name="agent-center" />
      <Stack.Screen name="tasks" />
      <Stack.Screen name="h/[serverId]/tasks" />
      <Stack.Screen name="schedules" />
      <Stack.Screen name="usage" />
      <Stack.Screen name="tmux-dashboard" />
      <Stack.Screen name="tmux-pane" />
      <Stack.Screen name="h/[serverId]/schedules" />
      <Stack.Screen name="h/[serverId]/schedules/[scheduleId]" />
      <Stack.Screen name="h/[serverId]/schedules/create" />
      <Stack.Screen name="h/[serverId]/usage" />
      <Stack.Screen name="h/[serverId]/loops" />
      <Stack.Screen name="h/[serverId]/loops/[loopId]" />
      <Stack.Screen name="h/[serverId]/loops/create" />
      <Stack.Screen name="h/[serverId]/open-project" />
      <Stack.Screen name="h/[serverId]/settings" />
      <Stack.Screen name="settings/hosts/[serverId]" />
    </Stack>
  );
}

function NavigationActiveWorkspaceObserver() {
  const navigationRef = useNavigationContainerRef();

  useEffect(() => {
    syncNavigationActiveWorkspace(navigationRef);
    const unsubscribeBrowserLocation = addBrowserActiveWorkspaceLocationListener();
    const unsubscribeState = navigationRef.addListener("state", () => {
      syncNavigationActiveWorkspace(navigationRef);
    });
    const unsubscribeReady = navigationRef.addListener("ready" as never, () => {
      syncNavigationActiveWorkspace(navigationRef);
    });
    return () => {
      unsubscribeBrowserLocation();
      unsubscribeState();
      unsubscribeReady();
    };
  }, [navigationRef]);

  return null;
}

function AppShell() {
  return (
    <SidebarAnimationProvider>
      <HorizontalScrollProvider>
        <OpenProjectListener />
        <AppWithSidebar>
          <RootStack />
        </AppWithSidebar>
      </HorizontalScrollProvider>
    </SidebarAnimationProvider>
  );
}

function RuntimeProviders({ children }: { children: ReactNode }) {
  return (
    <HostRuntimeBootstrapProvider>
      {isNative && <IdeaSync />}
      <PushNotificationRouter />
      <SidebarCalloutProvider>
        <ToastProvider>
          <ProvidersWrapper>{children}</ProvidersWrapper>
        </ToastProvider>
      </SidebarCalloutProvider>
    </HostRuntimeBootstrapProvider>
  );
}

function RootProviders({ children }: { children: ReactNode }) {
  return (
    <PortalProvider>
      <SafeAreaProvider>
        <KeyboardProvider>
          <QueryProvider>{children}</QueryProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </PortalProvider>
  );
}

export default function RootLayout() {
  const { theme } = useUnistyles();
  useForegroundReconnect();
  const gestureRootStyle = useMemo(
    () => ({ flex: 1, backgroundColor: theme.colors.surface0 }),
    [theme.colors.surface0],
  );

  return (
    <GestureHandlerRootView style={gestureRootStyle}>
      {isNative ? (
        <StatusBar barStyle={theme.colorScheme === "light" ? "dark-content" : "light-content"} />
      ) : null}
      <NavigationActiveWorkspaceObserver />
      <RootProviders>
        <RuntimeProviders>
          <ErrorBoundary fallbackLabel="The app encountered an error">
            <AppShell />
          </ErrorBoundary>
        </RuntimeProviders>
      </RootProviders>
    </GestureHandlerRootView>
  );
}
