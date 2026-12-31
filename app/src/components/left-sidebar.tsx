import { useSessionStore } from "@/stores/session-store";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";
import { router, usePathname } from "expo-router";
import {
  Calendar,
  Lightbulb,
  FolderPlus,
  Gauge,
  House,
  LayoutDashboard,
  MessagesSquare,
  Pin,
  PinOff,
  Plus,
  Settings,
  Terminal,
  X,
} from "lucide-react-native";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet as RNStyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { HostSwitcher } from "@/components/host-switcher";
import { Shortcut } from "@/components/ui/shortcut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useSidebarAnimation } from "@/contexts/sidebar-animation-context";
import { useOpenProjectPicker } from "@/hooks/use-open-project-picker";
import { useNewAgentAction } from "@/hooks/use-new-agent-action";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useSidebarShortcutModel } from "@/hooks/use-sidebar-shortcut-model";
import {
  type SidebarProjectEntry,
  useSidebarWorkspacesList,
} from "@/hooks/use-sidebar-workspaces-list";
import { useTmuxProjectCounts } from "@/hooks/use-tmux-project-counts";
import { useSoloAgentCounts } from "@/hooks/use-solo-agent-counts";
import { useLoopProjectCounts } from "@/hooks/use-loop-project-counts";
import { useScheduleProjectCounts } from "@/hooks/use-schedule-project-counts";
import type { ProjectPaneCounts } from "@/utils/tmux-project-matcher";
import { useHosts } from "@/runtime/host-runtime";
import {
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  selectIsAgentListOpen,
  usePanelStore,
} from "@/stores/panel-store";
import { goHome } from "@/utils/home-navigation";
import { resolveActiveHost } from "@/utils/active-host";
import { useWindowControlsPadding } from "@/utils/desktop-window";
import {
  buildHostDashboardRoute,
  buildHostOpenProjectRoute,
  buildHostTasksRoute,
  buildHostSessionsRoute,
  buildHostTmuxDashboardRoute,
  buildHostUsageRoute,
  buildSettingsRoute,
} from "@/utils/host-routes";
import { SidebarAgentListSkeleton } from "./sidebar-agent-list-skeleton";
import { SidebarCalloutSlot } from "./sidebar-callout-slot";
import { SidebarWorkspaceList } from "./sidebar-workspace-list";

const MIN_CHAT_WIDTH = 520;

type SidebarShortcutModel = ReturnType<typeof useSidebarShortcutModel>;
type SidebarTheme = ReturnType<typeof useUnistyles>["theme"];

interface LeftSidebarProps {
  selectedAgentId?: string;
}

interface SidebarSharedProps {
  theme: SidebarTheme;
  activeServerId: string | null;
  projects: SidebarProjectEntry[];
  isInitialLoad: boolean;
  isRevalidating: boolean;
  isManualRefresh: boolean;
  collapsedProjectKeys: SidebarShortcutModel["collapsedProjectKeys"];
  shortcutIndexByWorkspaceKey: SidebarShortcutModel["shortcutIndexByWorkspaceKey"];
  toggleProjectCollapsed: SidebarShortcutModel["toggleProjectCollapsed"];
  paneCountMap: Map<string, ProjectPaneCounts>;
  onPaneBadgePress: (projectRootPath: string) => void;
  onLoopBadgePress: () => void;
  onScheduleBadgePress: () => void;
  handleRefresh: () => void;
  handleNewAgent: () => void;
  handleOpenProject: () => void;
  handleSettings: () => void;
}

interface MobileSidebarProps extends SidebarSharedProps {
  insetsTop: number;
  insetsBottom: number;
  isOpen: boolean;
  closeToAgent: () => void;
  handleViewMoreNavigate: () => void;
  handleTasksNavigate: () => void;
  handleUsageNavigate: () => void;
  handleDashboardNavigate: () => void;
  handleTmuxDashboardNavigate: () => void;
}

interface DesktopSidebarProps extends SidebarSharedProps {
  insetsTop: number;
  isOpen: boolean;
  handleViewMore: () => void;
  handleTasksNavigate: () => void;
  handleUsageNavigate: () => void;
  handleDashboardNavigate: () => void;
  handleTmuxDashboardNavigate: () => void;
}

export const LeftSidebar = memo(function LeftSidebar({
  selectedAgentId: _selectedAgentId,
}: LeftSidebarProps) {
  void _selectedAgentId;

  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isCompactLayout = useIsCompactFormFactor();
  const isOpen = usePanelStore((state) =>
    selectIsAgentListOpen(state, { isCompact: isCompactLayout }),
  );
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const pathname = usePathname();
  const daemons = useHosts();
  const activeDaemon = useMemo(
    () => resolveActiveHost({ hosts: daemons, pathname }),
    [daemons, pathname],
  );
  const activeServerId = activeDaemon?.serverId ?? null;
  const { projects, isInitialLoad, isRevalidating, refreshAll } = useSidebarWorkspacesList({
    serverId: activeServerId,
    enabled: isCompactLayout || isOpen,
  });
  const { collapsedProjectKeys, shortcutIndexByWorkspaceKey, toggleProjectCollapsed } =
    useSidebarShortcutModel({ projects, isInitialLoad });
  const tmuxPaneCountMap = useTmuxProjectCounts(
    projects,
    activeServerId,
    isCompactLayout || isOpen,
  );
  const soloAgentCounts = useSoloAgentCounts(activeServerId);
  const loopCounts = useLoopProjectCounts(projects, activeServerId);
  const scheduleCounts = useScheduleProjectCounts(projects, activeServerId);
  const paneCountMap = useMemo(() => {
    const merged = new Map<string, ProjectPaneCounts>();
    const allKeys = new Set<string>([
      ...tmuxPaneCountMap.keys(),
      ...soloAgentCounts.keys(),
      ...loopCounts.keys(),
      ...scheduleCounts.keys(),
    ]);
    for (const key of allKeys) {
      const tmux = tmuxPaneCountMap.get(key);
      merged.set(key, {
        agentCount: soloAgentCounts.get(key) ?? 0,
        paneCount: tmux?.paneCount ?? 0,
        loopCount: loopCounts.get(key) ?? 0,
        scheduleCount: scheduleCounts.get(key) ?? 0,
      });
    }
    return merged;
  }, [tmuxPaneCountMap, soloAgentCounts, loopCounts, scheduleCounts]);

  const [isManualRefresh, setIsManualRefresh] = useState(false);

  const handleRefresh = useCallback(() => {
    setIsManualRefresh(true);
    refreshAll();
  }, [refreshAll]);

  const [prevRevalidating, setPrevRevalidating] = useState(isRevalidating);
  if (prevRevalidating !== isRevalidating) {
    setPrevRevalidating(isRevalidating);
    if (!isRevalidating && isManualRefresh) {
      setIsManualRefresh(false);
    }
  }

  const openProjectPicker = useOpenProjectPicker(activeServerId);

  const handleOpenProjectMobile = useCallback(() => {
    showMobileAgent();
    void openProjectPicker();
  }, [showMobileAgent, openProjectPicker]);

  const handleOpenProjectDesktop = useCallback(() => {
    void openProjectPicker();
  }, [openProjectPicker]);

  const newAgentAction = useNewAgentAction(activeServerId);

  const handleNewAgentMobile = useCallback(() => {
    showMobileAgent();
    void newAgentAction();
  }, [newAgentAction, showMobileAgent]);

  const handleNewAgentDesktop = useCallback(() => {
    void newAgentAction();
  }, [newAgentAction]);

  const handleSettingsMobile = useCallback(() => {
    showMobileAgent();
    router.navigate(buildSettingsRoute());
  }, [showMobileAgent]);

  const handleSettingsDesktop = useCallback(() => {
    router.navigate(buildSettingsRoute());
  }, []);

  const handleViewMoreNavigate = useCallback(() => {
    if (!activeServerId) {
      return;
    }
    router.navigate(buildHostSessionsRoute(activeServerId));
  }, [activeServerId]);

  const handleTasksNavigate = useCallback(() => {
    if (activeServerId) {
      router.navigate(buildHostTasksRoute(activeServerId));
    }
  }, [activeServerId]);

  const handleUsageNavigate = useCallback(() => {
    if (activeServerId) {
      router.navigate(buildHostUsageRoute(activeServerId));
    }
  }, [activeServerId]);

  const handleDashboardNavigate = useCallback(() => {
    if (activeServerId) {
      router.navigate(buildHostDashboardRoute(activeServerId));
    }
  }, [activeServerId]);

  const handleTmuxDashboardNavigate = useCallback(() => {
    if (activeServerId) {
      router.navigate(buildHostTmuxDashboardRoute(activeServerId));
    }
  }, [activeServerId]);

  const handlePaneBadgePress = useCallback(
    (projectRootPath: string) => {
      if (!activeServerId) {
        return;
      }
      router.navigate(
        (buildHostTmuxDashboardRoute(activeServerId) +
          "?dir=" +
          encodeURIComponent(projectRootPath)) as never,
      );
    },
    [activeServerId],
  );

  const sharedProps = {
    theme,
    activeServerId,
    projects,
    isInitialLoad,
    isRevalidating,
    isManualRefresh,
    collapsedProjectKeys,
    shortcutIndexByWorkspaceKey,
    toggleProjectCollapsed,
    paneCountMap,
    onPaneBadgePress: handlePaneBadgePress,
    onLoopBadgePress: handleTasksNavigate,
    onScheduleBadgePress: handleTasksNavigate,
    handleRefresh,
    handleNewAgent: handleNewAgentDesktop,
  };

  if (isCompactLayout) {
    return (
      <MobileSidebar
        {...sharedProps}
        insetsTop={insets.top}
        insetsBottom={insets.bottom}
        isOpen={isOpen}
        closeToAgent={showMobileAgent}
        handleNewAgent={handleNewAgentMobile}
        handleOpenProject={handleOpenProjectMobile}
        handleSettings={handleSettingsMobile}
        handleViewMoreNavigate={handleViewMoreNavigate}
        handleTasksNavigate={handleTasksNavigate}
        handleUsageNavigate={handleUsageNavigate}
        handleDashboardNavigate={handleDashboardNavigate}
        handleTmuxDashboardNavigate={handleTmuxDashboardNavigate}
      />
    );
  }

  return (
    <DesktopSidebar
      {...sharedProps}
      insetsTop={insets.top}
      isOpen={isOpen}
      handleOpenProject={handleOpenProjectDesktop}
      handleSettings={handleSettingsDesktop}
      handleViewMore={handleViewMoreNavigate}
      handleTasksNavigate={handleTasksNavigate}
      handleUsageNavigate={handleUsageNavigate}
      handleDashboardNavigate={handleDashboardNavigate}
      handleTmuxDashboardNavigate={handleTmuxDashboardNavigate}
    />
  );
});

function FooterIconButton({
  onPress,
  testID,
  accessibilityLabel,
  icon: Icon,
  theme,
}: {
  onPress: () => void;
  testID: string;
  accessibilityLabel: string;
  icon: typeof FolderPlus;
  theme: SidebarTheme;
}) {
  return (
    <Pressable
      style={styles.footerIconButton}
      testID={testID}
      nativeID={testID}
      collapsable={false}
      accessible
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
    >
      {({ hovered }) => (
        <Icon
          size={theme.iconSize.md}
          color={hovered ? theme.colors.foreground : theme.colors.foregroundMuted}
        />
      )}
    </Pressable>
  );
}

function AddProjectTooltipContent({
  newAgentKeys,
}: {
  newAgentKeys: ReturnType<typeof useShortcutKeys>;
}) {
  return (
    <View style={styles.tooltipRow}>
      <Text style={styles.tooltipText}>Add project</Text>
      {newAgentKeys ? <Shortcut chord={newAgentKeys} /> : null}
    </View>
  );
}

function SidebarFooter({
  theme,
  onHostSwitch,
  activeServerId,
  handleOpenProject,
  handleSettings,
  handleUsage,
}: {
  theme: SidebarTheme;
  activeServerId: string | null;
  handleOpenProject: () => void;
  handleSettings: () => void;
  handleUsage: () => void;
  onHostSwitch?: () => void;
}) {
  const newAgentKeys = useShortcutKeys("new-agent");
  return (
    <View style={styles.sidebarFooter}>
      <View style={styles.footerHostSlot}>
        <HostSwitcher serverId={activeServerId} onSwitch={onHostSwitch} />
      </View>
      <View style={styles.footerIconRow}>
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <FooterIconButton
              onPress={handleOpenProject}
              testID="sidebar-add-project"
              accessibilityLabel="Add project"
              icon={FolderPlus}
              theme={theme}
            />
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <AddProjectTooltipContent newAgentKeys={newAgentKeys} />
          </TooltipContent>
        </Tooltip>
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <FooterIconButton
              onPress={handleUsage}
              testID="sidebar-usage"
              accessibilityLabel="Usage"
              icon={Gauge}
              theme={theme}
            />
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <Text style={styles.tooltipText}>Usage</Text>
          </TooltipContent>
        </Tooltip>
        <FooterIconButton
          onPress={handleSettings}
          testID="sidebar-settings"
          accessibilityLabel="Settings"
          icon={Settings}
          theme={theme}
        />
      </View>
    </View>
  );
}

function MobileSidebar({
  theme,
  activeServerId,
  projects,
  isInitialLoad,
  isRevalidating,
  isManualRefresh,
  collapsedProjectKeys,
  shortcutIndexByWorkspaceKey,
  toggleProjectCollapsed,
  paneCountMap,
  onPaneBadgePress,
  onLoopBadgePress,
  onScheduleBadgePress,
  handleRefresh,
  handleNewAgent,
  handleOpenProject,
  handleSettings,
  insetsTop,
  insetsBottom,
  isOpen,
  closeToAgent,
  handleViewMoreNavigate,
  handleTasksNavigate,
  handleUsageNavigate,
  handleDashboardNavigate,
  handleTmuxDashboardNavigate,
}: MobileSidebarProps) {
  const {
    translateX,
    backdropOpacity,
    windowWidth,
    animateToOpen,
    animateToClose,
    isGesturing,
    gestureAnimatingRef,
    closeGestureRef,
  } = useSidebarAnimation();
  const closeTouchStartX = useSharedValue(0);
  const closeTouchStartY = useSharedValue(0);

  useEffect(() => {
    if (!isOpen || isWeb) return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      closeToAgent();
      return true;
    });
    return () => handler.remove();
  }, [isOpen, closeToAgent]);

  const handleCloseFromGesture = useCallback(() => {
    gestureAnimatingRef.current = true;
    closeToAgent();
  }, [closeToAgent, gestureAnimatingRef]);

  const handleViewMore = useCallback(() => {
    if (!activeServerId) {
      return;
    }
    translateX.value = -windowWidth;
    backdropOpacity.value = 0;
    closeToAgent();
    handleViewMoreNavigate();
  }, [
    activeServerId,
    backdropOpacity,
    closeToAgent,
    handleViewMoreNavigate,
    translateX,
    windowWidth,
  ]);

  const handleTasks = useCallback(() => {
    translateX.value = -windowWidth;
    backdropOpacity.value = 0;
    closeToAgent();
    handleTasksNavigate();
  }, [backdropOpacity, closeToAgent, handleTasksNavigate, translateX, windowWidth]);

  const handleUsage = useCallback(() => {
    translateX.value = -windowWidth;
    backdropOpacity.value = 0;
    closeToAgent();
    handleUsageNavigate();
  }, [backdropOpacity, closeToAgent, handleUsageNavigate, translateX, windowWidth]);

  const handleDashboard = useCallback(() => {
    translateX.value = -windowWidth;
    backdropOpacity.value = 0;
    closeToAgent();
    handleDashboardNavigate();
  }, [backdropOpacity, closeToAgent, handleDashboardNavigate, translateX, windowWidth]);

  const handleTmuxDashboard = useCallback(() => {
    translateX.value = -windowWidth;
    backdropOpacity.value = 0;
    closeToAgent();
    handleTmuxDashboardNavigate();
  }, [backdropOpacity, closeToAgent, handleTmuxDashboardNavigate, translateX, windowWidth]);

  const handleWorkspacePress = useCallback(() => {
    closeToAgent();
  }, [closeToAgent]);

  const closeGesture = useMemo(
    () =>
      Gesture.Pan()
        .withRef(closeGestureRef)
        .enabled(isOpen)
        .manualActivation(true)
        .onTouchesDown((event) => {
          const touch = event.changedTouches[0];
          if (!touch) {
            return;
          }
          closeTouchStartX.value = touch.absoluteX;
          closeTouchStartY.value = touch.absoluteY;
        })
        .onTouchesMove((event, stateManager) => {
          const touch = event.changedTouches[0];
          if (!touch || event.numberOfTouches !== 1) {
            stateManager.fail();
            return;
          }

          const deltaX = touch.absoluteX - closeTouchStartX.value;
          const deltaY = touch.absoluteY - closeTouchStartY.value;
          const absDeltaX = Math.abs(deltaX);
          const absDeltaY = Math.abs(deltaY);

          if (deltaX >= 10) {
            stateManager.fail();
            return;
          }
          if (absDeltaY > 10 && absDeltaY > absDeltaX) {
            stateManager.fail();
            return;
          }
          if (deltaX <= -15 && absDeltaX > absDeltaY) {
            stateManager.activate();
          }
        })
        .onStart(() => {
          isGesturing.value = true;
        })
        .onUpdate((event) => {
          const newTranslateX = Math.min(0, Math.max(-windowWidth, event.translationX));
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
          const shouldClose = event.translationX < -windowWidth / 3 || event.velocityX < -500;
          if (shouldClose) {
            animateToClose();
            runOnJS(handleCloseFromGesture)();
          } else {
            animateToOpen();
          }
        })
        .onFinalize(() => {
          isGesturing.value = false;
        }),
    [
      isOpen,
      closeGestureRef,
      closeTouchStartX,
      closeTouchStartY,
      isGesturing,
      windowWidth,
      translateX,
      backdropOpacity,
      animateToClose,
      animateToOpen,
      handleCloseFromGesture,
    ],
  );

  const mobileSidebarInsetStyle = useMemo(
    () => ({ width: windowWidth, paddingTop: insetsTop, paddingBottom: insetsBottom }),
    [windowWidth, insetsTop, insetsBottom],
  );

  const sidebarAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }));

  const backdropAnimatedStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const backdropStyle = useMemo(
    () => [staticStyles.backdrop, backdropAnimatedStyle],
    [backdropAnimatedStyle],
  );
  const mobileSidebarStyle = useMemo(
    () => [
      staticStyles.mobileSidebar,
      mobileSidebarInsetStyle,
      sidebarAnimatedStyle,
      { backgroundColor: theme.colors.surfaceSidebar },
    ],
    [mobileSidebarInsetStyle, sidebarAnimatedStyle, theme.colors.surfaceSidebar],
  );

  // Disable the entire closed drawer, including its transparent backdrop, even
  // if the native animation is interrupted by navigation.
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents={isOpen ? "auto" : "none"}
      accessibilityElementsHidden={!isOpen}
      importantForAccessibility={isOpen ? "auto" : "no-hide-descendants"}
    >
      <Animated.View style={backdropStyle} />

      <GestureDetector gesture={closeGesture} touchAction="pan-y">
        <Animated.View style={mobileSidebarStyle} pointerEvents="auto">
          <View style={styles.sidebarContent} pointerEvents="auto">
            <SidebarDestinations
              activeServerId={activeServerId}
              projectCount={isInitialLoad ? null : projects.length}
              theme={theme}
              handleNewAgent={handleNewAgent}
              handleViewMore={handleViewMore}
              handleDashboard={handleDashboard}
              handleTmuxDashboard={handleTmuxDashboard}
              handleTasks={handleTasks}
            />
            {isInitialLoad ? (
              <SidebarAgentListSkeleton />
            ) : (
              <SidebarWorkspaceList
                serverId={activeServerId}
                collapsedProjectKeys={collapsedProjectKeys}
                onToggleProjectCollapsed={toggleProjectCollapsed}
                shortcutIndexByWorkspaceKey={shortcutIndexByWorkspaceKey}
                paneCountMap={paneCountMap}
                onPaneBadgePress={onPaneBadgePress}
                onLoopBadgePress={onLoopBadgePress}
                onScheduleBadgePress={onScheduleBadgePress}
                projects={projects}
                isRefreshing={isManualRefresh && isRevalidating}
                onRefresh={handleRefresh}
                onWorkspacePress={handleWorkspacePress}
                onAddProject={handleOpenProject}
                parentGestureRef={closeGestureRef}
              />
            )}

            <SidebarFooter
              theme={theme}
              onHostSwitch={closeToAgent}
              activeServerId={activeServerId}
              handleOpenProject={handleOpenProject}
              handleSettings={handleSettings}
              handleUsage={handleUsage}
            />
          </View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function DesktopSidebar({
  theme,
  activeServerId,
  projects,
  isInitialLoad,
  isRevalidating,
  isManualRefresh,
  collapsedProjectKeys,
  shortcutIndexByWorkspaceKey,
  toggleProjectCollapsed,
  paneCountMap,
  onPaneBadgePress,
  onLoopBadgePress,
  onScheduleBadgePress,
  handleRefresh,
  handleNewAgent,
  handleOpenProject,
  handleSettings,
  insetsTop,
  isOpen,
  handleViewMore,
  handleTasksNavigate,
  handleUsageNavigate,
  handleDashboardNavigate,
  handleTmuxDashboardNavigate,
}: DesktopSidebarProps) {
  const padding = useWindowControlsPadding("sidebar");
  const { width: viewportWidth } = useWindowDimensions();
  const sidebarWidth = Math.min(
    usePanelStore((state) => state.sidebarWidth),
    Math.max(MIN_SIDEBAR_WIDTH, viewportWidth - MIN_CHAT_WIDTH),
  );
  const setSidebarWidth = usePanelStore((state) => state.setSidebarWidth);
  const startWidthRef = useRef(sidebarWidth);
  const resizeWidth = useSharedValue(sidebarWidth);

  useEffect(() => {
    resizeWidth.value = sidebarWidth;
  }, [sidebarWidth, resizeWidth]);

  const resizeGesture = useMemo(
    () =>
      Gesture.Pan()
        .hitSlop({ left: 8, right: 8, top: 0, bottom: 0 })
        // eslint-disable-next-line react-hooks/refs -- gesture callbacks only execute during user interaction, not render
        .onStart(() => {
          startWidthRef.current = sidebarWidth;
          resizeWidth.value = sidebarWidth;
        })
        // eslint-disable-next-line react-hooks/refs -- gesture callbacks only execute during user interaction, not render
        .onUpdate((event) => {
          // Dragging right (positive translationX) increases width
          const newWidth = startWidthRef.current + event.translationX;
          const maxWidth = Math.max(
            MIN_SIDEBAR_WIDTH,
            Math.min(MAX_SIDEBAR_WIDTH, viewportWidth - MIN_CHAT_WIDTH),
          );
          const clampedWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxWidth, newWidth));
          resizeWidth.value = clampedWidth;
        })
        .onEnd(() => {
          runOnJS(setSidebarWidth)(resizeWidth.value);
        }),
    [sidebarWidth, resizeWidth, setSidebarWidth, viewportWidth],
  );

  const resizeAnimatedStyle = useAnimatedStyle(() => ({
    width: resizeWidth.value,
  }));

  const paddingTopSpacerStyle = useMemo(() => ({ height: padding.top }), [padding.top]);
  const desktopSidebarStyle = useMemo(
    () => [staticStyles.desktopSidebar, resizeAnimatedStyle, { paddingTop: insetsTop }],
    [resizeAnimatedStyle, insetsTop],
  );
  const desktopSidebarBorderStyle = useMemo(() => [styles.desktopSidebarBorder, { flex: 1 }], []);
  const resizeHandleStyle = useMemo(
    () => [styles.resizeHandle, isWeb && ({ cursor: "col-resize" } as object)],
    [],
  );

  if (!isOpen) {
    return null;
  }

  return (
    <Animated.View style={desktopSidebarStyle}>
      <View style={desktopSidebarBorderStyle}>
        <View style={styles.sidebarDragArea}>
          <TitlebarDragRegion />
          {padding.top > 0 ? <View style={paddingTopSpacerStyle} /> : null}
          <SidebarDestinations
            activeServerId={activeServerId}
            projectCount={isInitialLoad ? null : projects.length}
            theme={theme}
            handleNewAgent={handleNewAgent}
            handleViewMore={handleViewMore}
            handleDashboard={handleDashboardNavigate}
            handleTmuxDashboard={handleTmuxDashboardNavigate}
            handleTasks={handleTasksNavigate}
          />
        </View>

        {isInitialLoad ? (
          <SidebarAgentListSkeleton />
        ) : (
          <SidebarWorkspaceList
            serverId={activeServerId}
            collapsedProjectKeys={collapsedProjectKeys}
            onToggleProjectCollapsed={toggleProjectCollapsed}
            shortcutIndexByWorkspaceKey={shortcutIndexByWorkspaceKey}
            paneCountMap={paneCountMap}
            onPaneBadgePress={onPaneBadgePress}
            onLoopBadgePress={onLoopBadgePress}
            onScheduleBadgePress={onScheduleBadgePress}
            projects={projects}
            isRefreshing={isManualRefresh && isRevalidating}
            onRefresh={handleRefresh}
            onAddProject={handleOpenProject}
          />
        )}

        <SidebarCalloutSlot />

        <SidebarFooter
          theme={theme}
          activeServerId={activeServerId}
          handleOpenProject={handleOpenProject}
          handleSettings={handleSettings}
          handleUsage={handleUsageNavigate}
        />

        {/* Resize handle - absolutely positioned over right border */}
        <GestureDetector gesture={resizeGesture}>
          <View style={resizeHandleStyle} />
        </GestureDetector>
      </View>
    </Animated.View>
  );
}

// Static styles for Animated.Views — must NOT use Unistyles dynamic theme to
// avoid the "Unable to find node on an unmounted component" crash when Unistyles
// tries to patch the native node that Reanimated also manages.
const staticStyles = RNStyleSheet.create({
  backdrop: {
    position: "absolute" as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
  mobileSidebar: {
    position: "absolute" as const,
    top: 0,
    left: 0,
    bottom: 0,
    overflow: "hidden" as const,
  },
  desktopSidebar: {
    position: "relative" as const,
  },
});

function SidebarDestinations({
  activeServerId,
  projectCount,
  theme,
  handleNewAgent,
  handleViewMore,
  handleDashboard,
  handleTmuxDashboard,
  handleTasks,
}: {
  activeServerId: string | null;
  projectCount: number | null;
  theme: SidebarTheme;
  handleNewAgent: () => void;
  handleViewMore: () => void;
  handleDashboard: () => void;
  handleTmuxDashboard: () => void;
  handleTasks: () => void;
}) {
  const pathname = usePathname();
  const { height } = useWindowDimensions();
  const isSessionsActive = pathname.includes("/sessions");
  const isTasksActive = /\/(tasks|schedules|loops)(\/|$)/.test(pathname);
  const isCompact = useIsCompactFormFactor();
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const pinned = usePanelStore((state) => state.tmuxPinned);
  const togglePin = usePanelStore((state) => state.toggleTmuxPinned);
  const openHome = useCallback(() => {
    if (isCompact) showMobileAgent();
    goHome();
  }, [isCompact, showMobileAgent]);
  const openProjects = useCallback(() => {
    if (!activeServerId) return;
    if (isCompact) showMobileAgent();
    router.navigate(buildHostOpenProjectRoute(activeServerId));
  }, [activeServerId, isCompact, showMobileAgent]);
  const isDashboardActive = pathname === "/dashboard" || /^\/h\/[^/]+\/dashboard$/.test(pathname);
  const isTmuxDashboardActive =
    pathname === "/tmux-dashboard" || /^\/h\/[^/]+\/tmux-dashboard$/.test(pathname);
  const agents = useSessionStore((state) =>
    activeServerId ? state.sessions[activeServerId]?.agents : undefined,
  );
  const pendingCount = useMemo(() => {
    let count = 0;
    if (!agents) return count;
    for (const agent of agents.values()) {
      if (
        !agent.archivedAt &&
        deriveSidebarStateBucket({
          status: agent.status,
          attentionReason: agent.attentionReason,
          pendingPermissionCount: agent.pendingPermissions.length,
        }) === "needs_input"
      )
        count++;
    }
    return count;
  }, [agents]);
  const terminal = (
    <View style={styles.terminalRow}>
      <View style={styles.navItem}>
        <SidebarHeaderRow
          compact
          icon={Terminal}
          iconColor={theme.colors.palette.orange[500]}
          label="Tmux"
          onPress={handleTmuxDashboard}
          isActive={isTmuxDashboardActive}
          testID="sidebar-tmux-dashboard"
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={pinned ? "Unpin Tmux" : "Pin Tmux"}
        testID="sidebar-toggle-tmux-pin"
        style={styles.pin}
        onPress={togglePin}
      >
        {pinned ? (
          <PinOff size={theme.iconSize.md} color={theme.colors.foregroundMuted} />
        ) : (
          <Pin size={theme.iconSize.md} color={theme.colors.foregroundMuted} />
        )}
      </Pressable>
    </View>
  );
  const destinations = (
    <View style={styles.navigation}>
      <View style={isCompact ? styles.menuActions : undefined}>
        <SidebarHeaderRow
          compact
          icon={House}
          iconColor={theme.colors.foregroundMuted}
          label="Home"
          onPress={openHome}
          testID="sidebar-home"
        />
        {isCompact && (
          <SidebarHeaderRow
            compact
            icon={X}
            iconColor={theme.colors.foregroundMuted}
            label="Close menu"
            onPress={showMobileAgent}
            testID="sidebar-close"
          />
        )}
      </View>
      <SidebarHeaderRow
        compact
        icon={Plus}
        iconColor={theme.colors.accent}
        label="New agent"
        onPress={handleNewAgent}
        testID="sidebar-new-agent"
      />
      <SidebarHeaderRow
        compact
        icon={LayoutDashboard}
        iconColor={theme.colors.palette.amber[500]}
        label="Inbox"
        badgeLabel={pendingCount ? String(pendingCount) : undefined}
        accessibilityLabel={pendingCount ? `Inbox, ${pendingCount} need input` : "Inbox"}
        onPress={handleDashboard}
        isActive={isDashboardActive}
        testID="sidebar-dashboard"
      />
      <SidebarHeaderRow
        compact
        icon={MessagesSquare}
        iconColor={theme.colors.palette.green[500]}
        label="Recent sessions"
        onPress={handleViewMore}
        isActive={isSessionsActive}
        testID="sidebar-sessions"
      />
      <SidebarHeaderRow
        compact
        icon={FolderPlus}
        iconColor={
          theme.colorScheme === "light" ? theme.colors.accent : theme.colors.palette.teal[200]
        }
        label="Projects"
        badgeLabel={projectCount?.toString()}
        accessibilityLabel={projectCount === null ? "Projects" : `Projects (${projectCount})`}
        onPress={openProjects}
        isActive={pathname.endsWith("/open-project")}
        testID="sidebar-projects"
      />
      {pinned ? terminal : null}
      <Text accessibilityRole="header" style={styles.navHeading}>
        Automation
      </Text>
      <SidebarHeaderRow
        compact
        icon={Lightbulb}
        iconColor={theme.colors.palette.orange[500]}
        label="Ideas"
        onPress={() => {
          if (isCompact) showMobileAgent();
          router.navigate({ pathname: "/ideas", params: activeServerId ? { serverId: activeServerId } : {} });
        }}
        isActive={pathname === "/ideas"}
        testID="sidebar-ideas"
      />
      <SidebarHeaderRow
        compact
        icon={Calendar}
        iconColor={theme.colors.palette.blue[500]}
        label="Tasks"
        onPress={handleTasks}
        isActive={isTasksActive}
        testID="sidebar-tasks"
      />
      {!pinned ? terminal : null}
    </View>
  );
  if (height < 680) return <ScrollView style={styles.shortNav}>{destinations}</ScrollView>;
  return destinations;
}

const styles = StyleSheet.create((theme) => ({
  navigation: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  menuActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  terminalRow: { flexDirection: "row", alignItems: "center" },
  pin: {
    width: { xs: 48, md: 38 },
    minHeight: { xs: 48, md: 38 },
    alignItems: "center",
    justifyContent: "center",
  },
  shortNav: { maxHeight: "48%" },
  navHeading: {
    marginHorizontal: theme.spacing[2],
    marginTop: theme.spacing[1],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
    fontWeight: theme.fontWeight.medium,
  },
  navItem: { flex: 1 },
  sidebarContent: {
    flex: 1,
    minHeight: 0,
  },
  desktopSidebarBorder: {
    borderRightWidth: 1,
    borderRightColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  resizeHandle: {
    position: "absolute",
    right: -5,
    top: 0,
    bottom: 0,
    width: 10,
    zIndex: 10,
  },
  sidebarDragArea: {
    position: "relative",
  },
  sidebarFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  footerHostSlot: {
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 0,
    marginRight: theme.spacing[2],
  },
  footerIconRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  footerIconButton: {
    width: { xs: 44, md: 30 },
    height: { xs: 44, md: 30 },
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.popoverForeground,
  },
}));
