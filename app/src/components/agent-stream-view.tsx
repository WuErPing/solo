import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  View,
  Text,
  Pressable,
  Platform,
  ActivityIndicator,
  StyleSheet as RNStyleSheet,
  type PressableStateCallbackType,
  type ViewStyle,
} from "react-native";
import { StyleSheet, useUnistyles, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor, MAX_CONTENT_WIDTH } from "@/constants/layout";
import { useHosts } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import { usePermissionTarget } from "@/stores/permission-target-store";
import {
  checkPermission,
  isExtendedGrant,
  type PermissionStatus,
} from "@/utils/permission-decision";
import { useRouter } from "expo-router";
import Animated, {
  FadeIn,
  FadeOut,
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { Check, ChevronDown, X } from "lucide-react-native";
import { usePanelStore } from "@/stores/panel-store";
import {
  AssistantMessage,
  UserMessage,
  ActivityLog,
  ToolCall,
  TodoListCard,
  CompactionMarker,
  TurnCopyButton,
  MessageOuterSpacingProvider,
  type InlinePathTarget,
} from "./message";
import { PlanCard } from "./plan-card";
import type { StreamItem } from "@/types/stream";
import type { PendingPermission } from "@/types/shared";
import type {
  AgentPermissionAction,
  AgentPermissionResponse,
} from "@server/server/agent/agent-sdk-types";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import { useSessionStore } from "@/stores/session-store";
import { useFileExplorerActions } from "@/hooks/use-file-explorer-actions";
import type { DaemonClient } from "@server/client/daemon-client";
import { ToolCallDetailsContent } from "./tool-call-details";
import { QuestionFormCard } from "./question-form-card";
import { ToolCallSheetProvider } from "./tool-call-sheet";
import {
  buildAgentStreamRenderModel,
  collectAssistantTurnContentForStreamRenderStrategy,
  getStreamNeighborItem,
  resolveStreamRenderStrategy,
  type AgentStreamRenderModel,
  type StreamSegmentRenderers,
  type StreamViewportHandle,
} from "./agent-stream-render-strategy";
import {
  type BottomAnchorLocalRequest,
  type BottomAnchorRouteRequest,
} from "./use-bottom-anchor-controller";
import { normalizeInlinePathTarget } from "@/utils/inline-path";
import { resolveWorkspaceIdByExecutionDirectory } from "@/utils/workspace-execution";
import { prepareWorkspaceTab } from "@/utils/workspace-navigation";
import { useStableEvent } from "@/hooks/use-stable-event";
import {
  getWorkingIndicatorDotStrength,
  WORKING_INDICATOR_CYCLE_MS,
  WORKING_INDICATOR_OFFSETS,
} from "@/utils/working-indicator";
import { isWeb } from "@/constants/platform";
import { SPACING, type Theme } from "@/styles/theme";

const isUserMessageItem = (item?: StreamItem) => item?.kind === "user_message";
const isToolSequenceItem = (item?: StreamItem) =>
  item?.kind === "tool_call" || item?.kind === "thought" || item?.kind === "todo_list";

const isSameAssistantBlockGroup = (params: {
  item: StreamItem | null | undefined;
  other: StreamItem | null | undefined;
}) =>
  params.item?.kind === "assistant_message" &&
  params.other?.kind === "assistant_message" &&
  params.item.blockGroupId !== undefined &&
  params.item.blockGroupId === params.other.blockGroupId;

const getAssistantBlockSpacing = (params: {
  item: StreamItem;
  aboveItem: StreamItem | null | undefined;
  belowItem: StreamItem | null | undefined;
}): "default" | "compactTop" | "compactBottom" | "compactBoth" => {
  if (params.item.kind !== "assistant_message") {
    return "default";
  }
  const compactTop = isSameAssistantBlockGroup({
    item: params.item,
    other: params.aboveItem,
  });
  const compactBottom = isSameAssistantBlockGroup({
    item: params.item,
    other: params.belowItem,
  });
  if (compactTop && compactBottom) {
    return "compactBoth";
  }
  if (compactTop) {
    return "compactTop";
  }
  if (compactBottom) {
    return "compactBottom";
  }
  return "default";
};
export interface AgentStreamViewHandle {
  scrollToBottom(reason?: BottomAnchorLocalRequest["reason"]): void;
  prepareForViewportChange(): void;
}

export interface AgentStreamViewProps {
  agentId: string;
  serverId?: string;
  agent: AgentScreenAgent;
  streamItems: StreamItem[];
  pendingPermissions: Map<string, PendingPermission>;
  routeBottomAnchorRequest?: BottomAnchorRouteRequest | null;
  isAuthoritativeHistoryReady?: boolean;
  onOpenWorkspaceFile?: (input: { filePath: string }) => void;
}

const AgentStreamViewComponent = forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(
  function AgentStreamView(
    {
      agentId,
      serverId,
      agent,
      streamItems,
      pendingPermissions,
      routeBottomAnchorRequest = null,
      isAuthoritativeHistoryReady = true,
      onOpenWorkspaceFile,
    },
    ref,
  ) {
    const viewportRef = useRef<StreamViewportHandle | null>(null);
    const router = useRouter();
    const isMobile = useIsCompactFormFactor();
    const streamRenderStrategy = useMemo(
      () =>
        resolveStreamRenderStrategy({
          platform: Platform.OS,
          isMobileBreakpoint: isMobile,
        }),
      [isMobile],
    );
    const [isNearBottom, setIsNearBottom] = useState(true);
    const [expandedInlineToolCallIds, setExpandedInlineToolCallIds] = useState<Set<string>>(
      new Set(),
    );
    const openFileExplorerForCheckout = usePanelStore((state) => state.openFileExplorerForCheckout);
    const setExplorerTabForCheckout = usePanelStore((state) => state.setExplorerTabForCheckout);

    // Get serverId (fallback to agent's serverId if not provided)
    const resolvedServerId = serverId ?? agent.serverId ?? "";

    const client = useSessionStore((state) => state.sessions[resolvedServerId]?.client ?? null);
    const streamHead = useSessionStore((state) =>
      state.sessions[resolvedServerId]?.agentStreamHead?.get(agentId),
    );

    const workspaceRoot = agent.cwd?.trim() || "";
    const workspaceId = resolveWorkspaceIdByExecutionDirectory({
      workspaces: useSessionStore.getState().sessions[resolvedServerId]?.workspaces?.values(),
      workspaceDirectory: workspaceRoot,
    });
    const { requestDirectoryListing } = useFileExplorerActions({
      serverId: resolvedServerId,
      workspaceId: workspaceId ?? undefined,
      workspaceRoot,
    });
    const openWorkspaceFile = useStableEvent(function openWorkspaceFile(input: {
      filePath: string;
    }) {
      onOpenWorkspaceFile?.(input);
    });
    // Keep entry/exit animations off on Android due to RN dispatchDraw crashes
    // tracked in react-native-reanimated#8422.
    const shouldDisableEntryExitAnimations = Platform.OS === "android";
    const scrollIndicatorFadeIn = shouldDisableEntryExitAnimations
      ? undefined
      : FadeIn.duration(200);
    const scrollIndicatorFadeOut = shouldDisableEntryExitAnimations
      ? undefined
      : FadeOut.duration(200);

    const [prevAgentIdForReset, setPrevAgentIdForReset] = useState(agentId);
    if (prevAgentIdForReset !== agentId) {
      setPrevAgentIdForReset(agentId);
      setIsNearBottom(true);
      setExpandedInlineToolCallIds(new Set());
    }

    const handleInlinePathPress = useCallback(
      (target: InlinePathTarget) => {
        if (!target.path) {
          return;
        }

        const normalized = normalizeInlinePathTarget(target.path, agent.cwd);
        if (!normalized) {
          return;
        }

        if (normalized.file) {
          if (onOpenWorkspaceFile) {
            openWorkspaceFile({ filePath: normalized.file });
            return;
          }

          if (workspaceId) {
            const route = prepareWorkspaceTab({
              serverId: resolvedServerId,
              workspaceId,
              target: { kind: "file", path: normalized.file },
            });
            router.navigate(route);
          }
          return;
        }

        void requestDirectoryListing(normalized.directory, {
          recordHistory: false,
          setCurrentPath: false,
        });

        const checkout = {
          serverId: resolvedServerId,
          cwd: agent.cwd,
          isGit: agent.projectPlacement?.checkout?.isGit ?? true,
        };
        setExplorerTabForCheckout({ ...checkout, tab: "files" });
        openFileExplorerForCheckout({
          isCompact: isMobile,
          checkout,
        });
      },
      [
        agent.cwd,
        agent.projectPlacement?.checkout?.isGit,
        isMobile,
        openFileExplorerForCheckout,
        onOpenWorkspaceFile,
        requestDirectoryListing,
        resolvedServerId,
        router,
        setExplorerTabForCheckout,
        openWorkspaceFile,
        workspaceId,
      ],
    );

    const handleToolCallOpenFile = useCallback(
      (filePath: string) => {
        handleInlinePathPress({ raw: filePath, path: filePath });
      },
      [handleInlinePathPress],
    );

    const baseRenderModel = useMemo(() => {
      return buildAgentStreamRenderModel({
        tail: streamItems,
        head: streamHead ?? [],
        platform: isWeb ? "web" : "native",
        isMobileBreakpoint: isMobile,
      });
    }, [isMobile, streamHead, streamItems]);
    useImperativeHandle(
      ref,
      () => ({
        scrollToBottom(reason = "jump-to-bottom") {
          viewportRef.current?.scrollToBottom(reason);
        },
        prepareForViewportChange() {
          viewportRef.current?.prepareForViewportChange();
        },
      }),
      [],
    );

    const scrollToBottom = useCallback(() => {
      viewportRef.current?.scrollToBottom("jump-to-bottom");
    }, []);

    const tightGap = SPACING[1];
    const assistantBlockGap = SPACING[3];
    const looseGap = SPACING[4];

    const getGapBetween = useCallback(
      (item: StreamItem | null, belowItem: StreamItem | null) => {
        if (!item || !belowItem) {
          return 0;
        }

        if (isUserMessageItem(item) && isUserMessageItem(belowItem)) {
          return tightGap;
        }
        if (isToolSequenceItem(item) && isToolSequenceItem(belowItem)) {
          return 0;
        }
        if (item.kind === "user_message" && isToolSequenceItem(belowItem)) {
          return looseGap;
        }
        if (item.kind === "assistant_message" && isToolSequenceItem(belowItem)) {
          return tightGap;
        }
        if (isToolSequenceItem(item) && belowItem.kind === "assistant_message") {
          return looseGap;
        }
        if (isSameAssistantBlockGroup({ item, other: belowItem })) {
          return assistantBlockGap;
        }
        return looseGap;
      },
      [assistantBlockGap, looseGap, tightGap],
    );

    const setInlineDetailsExpanded = useCallback(
      (itemId: string, expanded: boolean) => {
        if (!streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion()) {
          return;
        }
        setExpandedInlineToolCallIds((previous) => {
          const next = new Set(previous);
          if (expanded) {
            next.add(itemId);
          } else {
            next.delete(itemId);
          }
          return next;
        });
      },
      [streamRenderStrategy],
    );

    const renderUserMessageItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "user_message" }>,
        index: number,
        items: StreamItem[],
        seamAboveItem: StreamItem | null,
      ) => {
        const aboveItem =
          getStreamNeighborItem({
            strategy: streamRenderStrategy,
            items,
            index,
            relation: "above",
          }) ??
          seamAboveItem ??
          undefined;
        const belowItem = getStreamNeighborItem({
          strategy: streamRenderStrategy,
          items,
          index,
          relation: "below",
        });
        const isFirstInGroup = aboveItem?.kind !== "user_message";
        const isLastInGroup = belowItem?.kind !== "user_message";
        return (
          <UserMessage
            message={item.text}
            images={item.images}
            timestamp={item.timestamp.getTime()}
            isFirstInGroup={isFirstInGroup}
            isLastInGroup={isLastInGroup}
          />
        );
      },
      [streamRenderStrategy],
    );

    const renderAssistantMessageItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "assistant_message" }>,
        index: number,
        items: StreamItem[],
        seamAboveItem: StreamItem | null,
      ) => {
        const aboveItem =
          getStreamNeighborItem({
            strategy: streamRenderStrategy,
            items,
            index,
            relation: "above",
          }) ??
          seamAboveItem ??
          undefined;
        const belowItem = getStreamNeighborItem({
          strategy: streamRenderStrategy,
          items,
          index,
          relation: "below",
        });
        const spacing = getAssistantBlockSpacing({
          item,
          aboveItem,
          belowItem,
        });
        return (
          <AssistantMessage
            message={item.text}
            timestamp={item.timestamp.getTime()}
            onInlinePathPress={handleInlinePathPress}
            workspaceRoot={workspaceRoot}
            serverId={serverId}
            client={client}
            spacing={spacing}
          />
        );
      },
      [handleInlinePathPress, streamRenderStrategy, workspaceRoot, serverId, client],
    );

    const renderThoughtItem = useCallback(
      (item: Extract<StreamItem, { kind: "thought" }>, index: number, items: StreamItem[]) => {
        const nextItem = getStreamNeighborItem({
          strategy: streamRenderStrategy,
          items,
          index,
          relation: "below",
        });
        const isLastInSequence = nextItem?.kind !== "tool_call" && nextItem?.kind !== "thought";
        return (
          <ToolCallSlot
            itemId={item.id}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName="thinking"
            args={item.text}
            status={item.status === "ready" ? "completed" : "executing"}
            isLastInSequence={isLastInSequence}
          />
        );
      },
      [streamRenderStrategy, setInlineDetailsExpanded],
    );

    const renderToolCallItem = useCallback(
      (item: Extract<StreamItem, { kind: "tool_call" }>, index: number, items: StreamItem[]) => {
        const { payload } = item;
        const nextItem = getStreamNeighborItem({
          strategy: streamRenderStrategy,
          items,
          index,
          relation: "below",
        });
        const isLastInSequence = nextItem?.kind !== "tool_call" && nextItem?.kind !== "thought";

        if (payload.source === "agent") {
          const data = payload.data;

          return (
            <ToolCallSlot
              itemId={item.id}
              onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
              toolName={data.name}
              error={data.error}
              status={data.status}
              detail={data.detail}
              cwd={agent.cwd}
              metadata={data.metadata}
              isLastInSequence={isLastInSequence}
              onOpenFilePath={handleToolCallOpenFile}
            />
          );
        }

        const data = payload.data;
        return (
          <ToolCallSlot
            itemId={item.id}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName={data.toolName}
            args={data.arguments}
            result={data.result}
            status={data.status}
            isLastInSequence={isLastInSequence}
            onOpenFilePath={handleToolCallOpenFile}
          />
        );
      },
      [agent.cwd, streamRenderStrategy, setInlineDetailsExpanded, handleToolCallOpenFile],
    );

    const renderStreamItemContent = useCallback(
      (
        item: StreamItem,
        index: number,
        items: StreamItem[],
        seamAboveItem: StreamItem | null = null,
      ) => {
        switch (item.kind) {
          case "user_message":
            return renderUserMessageItem(item, index, items, seamAboveItem);

          case "assistant_message":
            return renderAssistantMessageItem(item, index, items, seamAboveItem);

          case "thought":
            return renderThoughtItem(item, index, items);

          case "tool_call":
            return renderToolCallItem(item, index, items);

          case "activity_log":
            return (
              <ActivityLog
                type={item.activityType}
                message={item.message}
                timestamp={item.timestamp.getTime()}
                metadata={item.metadata}
              />
            );

          case "todo_list":
            return <TodoListCard items={item.items} />;

          case "compaction":
            return <CompactionMarker status={item.status} preTokens={item.preTokens} />;

          default:
            return null;
        }
      },
      [renderUserMessageItem, renderAssistantMessageItem, renderThoughtItem, renderToolCallItem],
    );

    const renderStreamItem = useCallback(
      (
        item: StreamItem,
        index: number,
        items: StreamItem[],
        seamAboveItem: StreamItem | null = null,
      ) => {
        const content = renderStreamItemContent(item, index, items, seamAboveItem);
        if (!content) {
          return null;
        }

        const nextItem = getStreamNeighborItem({
          strategy: streamRenderStrategy,
          items,
          index,
          relation: "below",
        });
        const gapBelow = getGapBetween(item, nextItem ?? null);
        const isEndOfAssistantTurn =
          item.kind === "assistant_message" &&
          (nextItem?.kind === "user_message" ||
            (nextItem === undefined && agent.status !== "running"));

        return (
          <StreamItemWrapper gapBelow={gapBelow}>
            {content}
            {isEndOfAssistantTurn ? (
              <TurnCopyButtonSlot
                strategy={streamRenderStrategy}
                items={items}
                startIndex={index}
              />
            ) : null}
          </StreamItemWrapper>
        );
      },
      [getGapBetween, renderStreamItemContent, agent.status, streamRenderStrategy],
    );

    const toast = useToast();
    const target = usePermissionTarget((state) =>
      state.target?.agentId === agentId && state.target.serverId === resolvedServerId
        ? state.target
        : null,
    );
    const pendingPermissionItems = useMemo(() => {
      const items = Array.from(pendingPermissions.values()).filter(
        (perm) => perm.agentId === agentId,
      );
      if (target) {
        items.sort(
          (a, b) =>
            Number(a.request.id === target.requestId) - Number(b.request.id === target.requestId),
        );
      }
      return items;
    }, [pendingPermissions, agentId, target]);

    useEffect(() => {
      if (!target || !client) return;
      if (pendingPermissionItems.some((item) => item.request.id === target.requestId)) {
        scrollToBottom();
        return;
      }
      let cancelled = false;
      void checkPermission(() => client.fetchAgent(agentId), target.requestId).then((status) => {
        if (cancelled || usePermissionTarget.getState().target !== target || status === "pending")
          return;
        usePermissionTarget.setState({ target: null });
        toast.show(
          status === "closed"
            ? "This request was already handled or has expired."
            : "Could not verify this request. Check your host connection.",
        );
      });
      return () => {
        cancelled = true;
      };
    }, [agentId, client, pendingPermissionItems, scrollToBottom, target, toast]);

    const showWorkingIndicator = agent.status === "running";
    const pendingPermissionsNode = useMemo(
      () =>
        pendingPermissionItems.length > 0 ? (
          <View style={stylesheet.permissionsContainer}>
            {pendingPermissionItems.map((permission) => (
              <PermissionRequestCard
                key={permission.key}
                permission={permission}
                client={client}
                serverId={resolvedServerId}
                workspaceId={workspaceId}
                cwd={workspaceRoot}
                targeted={permission.request.id === target?.requestId}
              />
            ))}
          </View>
        ) : null,
      [client, pendingPermissionItems, resolvedServerId, workspaceId, workspaceRoot, target],
    );
    const workingIndicatorNode = useMemo(
      () =>
        showWorkingIndicator ? (
          <View style={stylesheet.bottomBarWrapper}>
            <WorkingIndicator />
          </View>
        ) : null,
      [showWorkingIndicator],
    );
    const renderModel = useMemo<AgentStreamRenderModel>(() => {
      return {
        ...baseRenderModel,
        boundary: {
          ...baseRenderModel.boundary,
          historyToHeadGap: getGapBetween(
            baseRenderModel.history.at(-1) ?? null,
            baseRenderModel.segments.liveHead[0] ?? null,
          ),
        },
        auxiliary: {
          pendingPermissions: pendingPermissionsNode,
          workingIndicator: workingIndicatorNode,
        },
      };
    }, [baseRenderModel, getGapBetween, pendingPermissionsNode, workingIndicatorNode]);

    const emptyStateStyle = useMemo(() => [stylesheet.emptyState, stylesheet.contentWrapper], []);
    const listEmptyComponent = useMemo(() => {
      if (
        renderModel.boundary.hasVirtualizedHistory ||
        renderModel.boundary.hasMountedHistory ||
        renderModel.boundary.hasLiveHead ||
        renderModel.auxiliary.pendingPermissions ||
        renderModel.auxiliary.workingIndicator
      ) {
        return null;
      }

      return (
        <View style={emptyStateStyle}>
          <Text style={stylesheet.emptyStateText}>Start chatting with this agent...</Text>
        </View>
      );
    }, [renderModel, emptyStateStyle]);

    const historyItems = renderModel.history;
    const _liveHeadItems = renderModel.segments.liveHead;
    const { boundary, auxiliary } = renderModel;
    const lastHistoryItem = historyItems.at(-1) ?? null;

    const historyIndexById = useMemo(() => {
      const indexById = new Map<string, number>();
      historyItems.forEach((item, index) => {
        indexById.set(item.id, index);
      });
      return indexById;
    }, [historyItems]);

    const renderHistoryRow = useCallback(
      (item: StreamItem) => {
        const historyIndex = historyIndexById.get(item.id);
        if (historyIndex === undefined) {
          return null;
        }
        return renderStreamItem(item, historyIndex, historyItems);
      },
      [historyIndexById, historyItems, renderStreamItem],
    );

    const renderHistoryVirtualizedRow = useCallback<
      StreamSegmentRenderers["renderHistoryVirtualizedRow"]
    >((item) => renderHistoryRow(item), [renderHistoryRow]);
    const renderHistoryMountedRow = useCallback<StreamSegmentRenderers["renderHistoryMountedRow"]>(
      (item) => renderHistoryRow(item),
      [renderHistoryRow],
    );
    const renderLiveHeadRow = useCallback<StreamSegmentRenderers["renderLiveHeadRow"]>(
      (item, index, items) =>
        renderStreamItem(item, index, items, index === 0 ? lastHistoryItem : null),
      [lastHistoryItem, renderStreamItem],
    );
    const liveAuxiliaryHeaderStyle = useMemo(() => {
      let headerPadding: { paddingBottom: number } | { paddingTop: number } | null;
      if (!boundary.hasLiveHead) headerPadding = null;
      else if (streamRenderStrategy.getFlatListInverted())
        headerPadding = { paddingBottom: looseGap };
      else headerPadding = { paddingTop: looseGap };
      return [stylesheet.listHeaderContent, headerPadding];
    }, [boundary.hasLiveHead, streamRenderStrategy, looseGap]);
    const renderLiveAuxiliary = useCallback<StreamSegmentRenderers["renderLiveAuxiliary"]>(() => {
      if (!auxiliary.pendingPermissions && !auxiliary.workingIndicator) {
        return null;
      }
      return (
        <View style={stylesheet.contentWrapper}>
          <View style={liveAuxiliaryHeaderStyle}>
            {auxiliary.pendingPermissions}
            {auxiliary.workingIndicator}
          </View>
        </View>
      );
    }, [auxiliary.pendingPermissions, auxiliary.workingIndicator, liveAuxiliaryHeaderStyle]);

    const renderers = useMemo<StreamSegmentRenderers>(
      () => ({
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      }),
      [
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      ],
    );

    const streamScrollEnabled =
      !streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion() ||
      expandedInlineToolCallIds.size === 0;

    return (
      <ToolCallSheetProvider>
        <View style={stylesheet.container}>
          <MessageOuterSpacingProvider disableOuterSpacing>
            {streamRenderStrategy.render({
              agentId,
              segments: renderModel.segments,
              boundary,
              renderers,
              listEmptyComponent,
              viewportRef,
              routeBottomAnchorRequest,
              isAuthoritativeHistoryReady,
              onNearBottomChange: setIsNearBottom,
              scrollEnabled: streamScrollEnabled,
              listStyle: stylesheet.list,
              baseListContentContainerStyle: stylesheet.listContentContainer,
              forwardListContentContainerStyle: stylesheet.forwardListContentContainer,
            })}
          </MessageOuterSpacingProvider>
          {!isNearBottom && (
            <Animated.View
              style={staticStyles.scrollToBottomContainer}
              entering={scrollIndicatorFadeIn}
              exiting={scrollIndicatorFadeOut}
            >
              <View style={stylesheet.scrollToBottomInner}>
                <Pressable
                  style={stylesheet.scrollToBottomButton}
                  onPress={scrollToBottom}
                  accessibilityRole="button"
                  accessibilityLabel="Scroll to bottom"
                  testID="scroll-to-bottom-button"
                >
                  <ChevronDown size={24} color={stylesheet.scrollToBottomIcon.color} />
                </Pressable>
              </View>
            </Animated.View>
          )}
        </View>
      </ToolCallSheetProvider>
    );
  },
);

export const AgentStreamView = memo(AgentStreamViewComponent);
AgentStreamView.displayName = "AgentStreamView";

function WorkingIndicator() {
  const { theme } = useUnistyles();
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = 0;
    progress.value = withRepeat(
      withTiming(1, {
        duration: WORKING_INDICATOR_CYCLE_MS,
        easing: Easing.linear,
      }),
      -1,
      false,
    );

    return () => {
      cancelAnimation(progress);
      progress.value = 0;
    };
  }, [progress]);

  const translateDistance = -2;
  const dotOneStyle = useAnimatedStyle(() => {
    const strength = getWorkingIndicatorDotStrength(progress.value, WORKING_INDICATOR_OFFSETS[0]);
    return {
      opacity: 0.3 + strength * 0.7,
      transform: [{ translateY: strength * translateDistance }],
    };
  });

  const dotTwoStyle = useAnimatedStyle(() => {
    const strength = getWorkingIndicatorDotStrength(progress.value, WORKING_INDICATOR_OFFSETS[1]);
    return {
      opacity: 0.3 + strength * 0.7,
      transform: [{ translateY: strength * translateDistance }],
    };
  });

  const dotThreeStyle = useAnimatedStyle(() => {
    const strength = getWorkingIndicatorDotStrength(progress.value, WORKING_INDICATOR_OFFSETS[2]);
    return {
      opacity: 0.3 + strength * 0.7,
      transform: [{ translateY: strength * translateDistance }],
    };
  });

  // Plain theme-derived style object — must NOT be a Unistyles style: on web
  // those carry metadata that Reanimated's style validator rejects.
  const dotBaseStyle = useMemo(
    (): ViewStyle => ({
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: theme.colors.foregroundMuted,
    }),
    [theme],
  );
  const dotOneCombinedStyle = useMemo(
    () => [dotBaseStyle, dotOneStyle],
    [dotBaseStyle, dotOneStyle],
  );
  const dotTwoCombinedStyle = useMemo(
    () => [dotBaseStyle, dotTwoStyle],
    [dotBaseStyle, dotTwoStyle],
  );
  const dotThreeCombinedStyle = useMemo(
    () => [dotBaseStyle, dotThreeStyle],
    [dotBaseStyle, dotThreeStyle],
  );

  return (
    <View style={stylesheet.workingIndicatorBubble}>
      <View style={stylesheet.workingDotsRow}>
        <Animated.View style={dotOneCombinedStyle} />
        <Animated.View style={dotTwoCombinedStyle} />
        <Animated.View style={dotThreeCombinedStyle} />
      </View>
    </View>
  );
}

// Permission Request Card Component
type TurnContentStrategy = Parameters<
  typeof collectAssistantTurnContentForStreamRenderStrategy
>[0]["strategy"];

interface TurnCopyButtonSlotProps {
  strategy: TurnContentStrategy;
  items: StreamItem[];
  startIndex: number;
}

function TurnCopyButtonSlot({ strategy, items, startIndex }: TurnCopyButtonSlotProps) {
  const getContent = useCallback(
    () =>
      collectAssistantTurnContentForStreamRenderStrategy({
        strategy,
        items,
        startIndex,
      }),
    [strategy, items, startIndex],
  );
  return <TurnCopyButton getContent={getContent} />;
}

interface ToolCallSlotProps
  extends Omit<ComponentProps<typeof ToolCall>, "onInlineDetailsExpandedChange"> {
  itemId: string;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
}

function ToolCallSlot({
  itemId,
  onInlineDetailsExpandedChangeByItemId,
  ...rest
}: ToolCallSlotProps) {
  const handleExpandedChange = useCallback(
    (expanded: boolean) => onInlineDetailsExpandedChangeByItemId(itemId, expanded),
    [onInlineDetailsExpandedChangeByItemId, itemId],
  );
  return <ToolCall {...rest} onInlineDetailsExpandedChange={handleExpandedChange} />;
}

const ThemedActivityIndicator = withUnistyles(ActivityIndicator);
const ThemedCheckIcon = withUnistyles(Check);
const ThemedXIcon = withUnistyles(X);

const primaryColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});
const mutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const pressableStyle = ({
  pressed,
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) => [
  permissionStyles.optionButton,
  hovered ? permissionStyles.optionButtonHovered : null,
  pressed ? permissionStyles.optionButtonPressed : null,
];

interface PermissionActionButtonProps {
  action: AgentPermissionAction;
  isRespondingAction: boolean;
  isResponding: boolean;
  isPrimary: boolean;
  Icon: typeof ThemedCheckIcon;
  testID: string;
  onPress: (action: AgentPermissionAction) => void;
}

function PermissionActionButton({
  action,
  isRespondingAction,
  isResponding,
  isPrimary,
  Icon,
  testID,
  onPress,
}: PermissionActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  const optionTextStyle = isPrimary ? optionTextPrimaryStyle : permissionStyles.optionText;
  const colorMapping = isPrimary ? primaryColorMapping : mutedColorMapping;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: isResponding, busy: isRespondingAction }}
      testID={testID}
      style={pressableStyle}
      onPress={handlePress}
      disabled={isResponding}
    >
      {isRespondingAction ? (
        <ThemedActivityIndicator size="small" uniProps={colorMapping} />
      ) : (
        <View style={permissionStyles.optionContent}>
          <Icon size={14} uniProps={colorMapping} />
          <Text style={optionTextStyle}>{action.label}</Text>
        </View>
      )}
    </Pressable>
  );
}

type DecisionStatus = PermissionStatus | "sending" | "checking" | null;

function PermissionHeader({
  serverId,
  workspaceId,
  cwd,
  targeted,
  status,
  checkStatus,
}: {
  serverId: string;
  workspaceId: string | null;
  cwd: string;
  targeted: boolean;
  status: DecisionStatus;
  checkStatus: () => void;
}) {
  const host = useHosts().find((item) => item.serverId === serverId)?.label || serverId;
  const workspace = useSessionStore((state) =>
    workspaceId ? state.sessions[serverId]?.workspaces.get(workspaceId) : null,
  );
  const branch = workspace?.gitRuntime?.currentBranch;
  const context = [host, workspace?.projectDisplayName || cwd, branch || workspace?.name]
    .filter(Boolean)
    .join(" · ");

  const notice =
    status === "sending"
      ? "Waiting for host confirmation…"
      : status === "checking"
        ? "Checking request status…"
        : status === "pending"
          ? "The host still needs your decision. You can try again."
          : status === "unknown"
            ? "Delivery unconfirmed. Reconnect and check before trying again."
            : status === "closed"
              ? "This request was already handled or has expired."
              : null;
  return (
    <>
      <Text selectable style={permissionStyles.description}>
        {targeted ? "From notification · " : ""}
        {context}
      </Text>
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={permissionStyles.question}>
          {notice}
        </Text>
      ) : null}
      {status === "unknown" ? (
        <Pressable accessibilityRole="button" style={pressableStyle} onPress={checkStatus}>
          <Text style={permissionStyles.optionText}>Check status</Text>
        </Pressable>
      ) : null}
    </>
  );
}

function PermissionRequestCard({
  permission,
  client,
  serverId,
  workspaceId,
  cwd,
  targeted,
}: {
  permission: PendingPermission;
  client: DaemonClient | null;
  serverId: string;
  workspaceId: string | null;
  cwd: string;
  targeted: boolean;
}) {
  const isMobile = useIsCompactFormFactor();
  const toast = useToast();
  const { request } = permission;
  const isPlanRequest = request.kind === "plan";
  const title = isPlanRequest ? "Plan" : (request.title ?? request.name ?? "Permission Required");
  const description = request.description ?? "";
  const resolvedToolCallDetail = useMemo(
    () =>
      request.detail ?? {
        type: "unknown" as const,
        input: request.input ?? null,
        output: null,
      },
    [request.detail, request.input],
  );
  const resolvedActions = useMemo((): AgentPermissionAction[] => {
    if (request.kind === "question") {
      return [];
    }
    if (Array.isArray(request.actions) && request.actions.length > 0) {
      return request.actions;
    }
    return [
      {
        id: "reject",
        label: "Deny",
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: "accept",
        label: isPlanRequest ? "Implement" : "Allow once",
        behavior: "allow",
        variant: "primary",
      },
    ];
  }, [isPlanRequest, request]);

  const planMarkdown = useMemo(() => {
    if (!request) {
      return undefined;
    }
    const planFromMetadata =
      typeof request.metadata?.planText === "string" ? request.metadata.planText : undefined;
    if (planFromMetadata) {
      return planFromMetadata;
    }
    const candidate = request.input?.["plan"];
    if (typeof candidate === "string") {
      return candidate;
    }
    return undefined;
  }, [request]);

  const [expanded, setExpanded] = useState(false);
  const toggleExpanded = useCallback(() => setExpanded((value) => !value), []);
  const hasExtendedActions = resolvedActions.some(isExtendedGrant);
  const actions = expanded
    ? resolvedActions
    : resolvedActions.filter((action) => !isExtendedGrant(action));
  const [status, setStatus] = useState<DecisionStatus>(null);
  const [respondingActionId, setRespondingActionId] = useState<string | null>(null);
  const busy = useRef(false);
  const isResponding = status !== null && status !== "pending";
  const requestId = request.id;
  const { agentId } = permission;

  const checkStatus = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setStatus("checking");
    const result = client?.isConnected
      ? await checkPermission(() => client.fetchAgent(agentId), requestId)
      : "unknown";
    busy.current = false;
    setStatus(result);
  }, [agentId, client, requestId]);

  const handleResponse = useCallback(
    async (response: AgentPermissionResponse) => {
      if (busy.current || isResponding) return;
      if (!client?.isConnected) {
        setStatus("unknown");
        return;
      }
      busy.current = true;
      setStatus("sending");
      setRespondingActionId(response.selectedActionId ?? null);
      if (targeted) usePermissionTarget.setState({ target: null });
      try {
        const { resolution } = await client.respondToPermissionAndWait(
          agentId,
          requestId,
          response,
          15000,
        );
        setStatus("closed");
        toast.show(
          resolution.behavior === "deny"
            ? "Host confirmed denial."
            : request.kind === "question"
              ? "Host received the answer."
              : "Host confirmed approval.",
        );
      } catch {
        // Never automatically replay an approval when its acknowledgement was lost.
        busy.current = false;
        setRespondingActionId(null);
        await checkStatus();
      }
    },
    [agentId, checkStatus, client, isResponding, request.kind, requestId, targeted, toast],
  );

  const handleActionPress = useCallback(
    (action: AgentPermissionAction) => {
      void handleResponse(
        action.behavior === "allow"
          ? { behavior: "allow", selectedActionId: action.id }
          : { behavior: "deny", selectedActionId: action.id, message: "Denied by user" },
      );
    },
    [handleResponse],
  );

  const header = (
    <PermissionHeader
      serverId={serverId}
      workspaceId={workspaceId}
      cwd={cwd}
      targeted={targeted}
      status={status}
      checkStatus={checkStatus}
    />
  );
  const optionsContainerStyle = useMemo(
    () => [
      permissionStyles.optionsContainer,
      !isMobile && permissionStyles.optionsContainerDesktop,
    ],
    [isMobile],
  );

  if (status === "closed") return <View style={permissionStyles.container}>{header}</View>;
  if (request.kind === "question") {
    return (
      <>
        {header}
        <QuestionFormCard
          permission={permission}
          onRespond={handleResponse}
          isResponding={isResponding}
        />
      </>
    );
  }

  const footer = (
    <>
      <Text testID="permission-request-question" style={permissionStyles.question}>
        {isPlanRequest ? "How would you like to proceed?" : request.name || "Review this operation"}
      </Text>
      {hasExtendedActions ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggleExpanded}
          style={pressableStyle}
        >
          <Text style={permissionStyles.optionText}>
            {expanded ? "Hide broader permissions" : "More options · broader permissions"}
          </Text>
        </Pressable>
      ) : null}

      <View style={optionsContainerStyle}>
        {actions.map((action) => {
          const isPrimary = action.variant === "primary";
          const isRespondingAction = respondingActionId === action.id;
          const Icon = action.behavior === "allow" ? ThemedCheckIcon : ThemedXIcon;
          let testID: string;
          if (action.behavior === "deny") testID = "permission-request-deny";
          else if (action.id === "accept" || action.id === "implement")
            testID = "permission-request-accept";
          else testID = `permission-request-action-${action.id}`;

          return (
            <PermissionActionButton
              key={action.id}
              action={action}
              isRespondingAction={isRespondingAction}
              isResponding={isResponding}
              isPrimary={isPrimary}
              Icon={Icon}
              testID={testID}
              onPress={handleActionPress}
            />
          );
        })}
      </View>
    </>
  );

  if (isPlanRequest && planMarkdown) {
    return (
      <>
        {header}
        <PlanCard
          title={title}
          description={description}
          text={planMarkdown}
          footer={footer}
          disableOuterSpacing
        />
      </>
    );
  }

  return (
    <View style={permissionStyles.container}>
      {header}
      <Text style={permissionStyles.title}>{title}</Text>

      {description ? <Text style={permissionStyles.description}>{description}</Text> : null}

      {planMarkdown ? (
        <PlanCard title="Proposed plan" text={planMarkdown} disableOuterSpacing />
      ) : null}

      {!isPlanRequest ? (
        <ToolCallDetailsContent detail={resolvedToolCallDetail} maxHeight={200} />
      ) : null}

      {footer}
    </View>
  );
}

// Static styles for the Reanimated entering/exiting container — must NOT use
// Unistyles styles: on web they carry metadata that Reanimated's style
// validator rejects.
const staticStyles = RNStyleSheet.create({
  scrollToBottomContainer: {
    position: "absolute",
    bottom: 16,
    left: 0,
    right: 0,
    alignItems: "center",
    pointerEvents: "box-none",
  },
});

const stylesheet = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  contentWrapper: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
  },
  listContentContainer: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: {
      xs: theme.spacing[2],
      md: theme.spacing[4],
    },
  },
  forwardListContentContainer: {
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  list: {
    flex: 1,
  },
  streamItemWrapper: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[12],
  },
  permissionsContainer: {
    gap: theme.spacing[2],
  },
  listHeaderContent: {
    gap: theme.spacing[3],
  },
  bottomBarWrapper: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    marginTop: theme.spacing[4],
    paddingLeft: 3,
    paddingRight: 3,
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[2],
    gap: theme.spacing[2],
  },
  workingIndicatorBubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: 0,
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    backgroundColor: "transparent",
    borderWidth: 0,
    alignSelf: "flex-start",
  },
  workingDotsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  syncingIndicator: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
  },
  syncingIndicatorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  invertedWrapper: {
    transform: [{ scaleY: -1 }],
    width: "100%",
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  scrollToBottomInner: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: "center",
    alignItems: "center",
  },
  scrollToBottomButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
  },
  scrollToBottomIcon: {
    color: theme.colors.foreground,
  },
}));

const permissionStyles = StyleSheet.create((theme) => ({
  container: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  title: {
    fontSize: theme.fontSize.base,
    lineHeight: 22,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.xs,
  },
  question: {
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
    color: theme.colors.foregroundMuted,
  },
  optionsContainer: {
    gap: theme.spacing[2],
  },
  optionsContainerDesktop: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    alignItems: "center",
    width: "100%",
  },
  optionButton: {
    minHeight: 48,
    justifyContent: "center",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    borderWidth: theme.borderWidth[1],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.borderAccent,
  },
  optionButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  optionButtonPressed: {
    opacity: 0.9,
  },
  optionContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  optionText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  optionTextPrimary: {
    color: theme.colors.foreground,
  },
}));

const optionTextPrimaryStyle = [permissionStyles.optionText, permissionStyles.optionTextPrimary];

interface StreamItemWrapperProps {
  gapBelow: number;
  children: ReactNode;
}

function StreamItemWrapper({ gapBelow, children }: StreamItemWrapperProps) {
  const wrapperStyle = useMemo(
    () => [stylesheet.streamItemWrapper, { marginBottom: gapBelow }],
    [gapBelow],
  );
  return <View style={wrapperStyle}>{children}</View>;
}
