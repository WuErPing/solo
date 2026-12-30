import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TextInputInstance } from "react-native";
import { router, usePathname, type Href } from "expo-router";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useSessionStore } from "@/stores/session-store";
import { keyboardActionDispatcher } from "@/keyboard/keyboard-action-dispatcher";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useAggregatedTmuxAgents, type TmuxAgentOrPane } from "@/hooks/use-tmux-agents";
import { useTmuxAgentStore } from "@/stores/tmux-agent-store";
import { useHosts } from "@/runtime/host-runtime";
import {
  buildWorkspaceTabPersistenceKey,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { findPaneById } from "@/stores/workspace-layout-actions";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useNewAgentAction } from "@/hooks/use-new-agent-action";
import {
  clearCommandCenterFocusRestoreElement,
  takeCommandCenterFocusRestoreElement,
} from "@/utils/command-center-focus-restore";
import {
  buildHostAgentDetailRoute,
  buildHostWorkspaceRoute,
  parseHostWorkspaceRouteFromPathname,
  buildSettingsRoute,
} from "@/utils/host-routes";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { chordStringToShortcutKeys } from "@/keyboard/shortcut-string";
import { getBindingIdForAction, getDefaultKeysForAction } from "@/keyboard/keyboard-shortcuts";
import { useKeyboardShortcutOverrides } from "@/hooks/use-keyboard-shortcut-overrides";
import { getShortcutOs } from "@/utils/shortcut-platform";
import { getIsElectronRuntime } from "@/constants/layout";
import { resolveWorkspaceIdByExecutionDirectory } from "@/utils/workspace-execution";
import { prepareWorkspaceTab } from "@/utils/workspace-navigation";
import { focusWithRetries } from "@/utils/web-focus";
import { useActiveServerId } from "@/hooks/use-active-server-id";

const EMPTY_AGENTS: AggregatedAgent[] = [];
const EMPTY_ACTION_ITEMS: CommandCenterActionItem[] = [];
const EMPTY_COMMAND_CENTER_ITEMS: CommandCenterItem[] = [];

function isMatch(agent: AggregatedAgent, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const title = (agent.title ?? "New agent").toLowerCase();
  const cwd = agent.cwd.toLowerCase();
  return (
    title.includes(q) ||
    cwd.includes(q) ||
    agent.serverLabel.toLowerCase().includes(q) ||
    ((agent.pendingPermissionCount ?? 0) > 0 && "pending permission approval".includes(q))
  );
}

function sortAgents(left: AggregatedAgent, right: AggregatedAgent): number {
  const leftNeedsInput = (left.pendingPermissionCount ?? 0) > 0 ? 1 : 0;
  const rightNeedsInput = (right.pendingPermissionCount ?? 0) > 0 ? 1 : 0;
  if (leftNeedsInput !== rightNeedsInput) return rightNeedsInput - leftNeedsInput;

  const leftAttention = left.requiresAttention ? 1 : 0;
  const rightAttention = right.requiresAttention ? 1 : 0;
  if (leftAttention !== rightAttention) return rightAttention - leftAttention;

  const leftRunning = left.status === "running" ? 1 : 0;
  const rightRunning = right.status === "running" ? 1 : 0;
  if (leftRunning !== rightRunning) return rightRunning - leftRunning;

  return right.lastActivityAt.getTime() - left.lastActivityAt.getTime();
}

interface CommandCenterActionDefinition {
  id: string;
  title: string;
  icon?: "plus" | "settings";
  actionId?: string;
  keywords: string[];
  routeKind: "settings" | "none";
}

const COMMAND_CENTER_ACTIONS: readonly CommandCenterActionDefinition[] = [
  {
    id: "new-agent",
    title: "New agent",
    icon: "plus",
    actionId: "new-agent",
    keywords: ["new", "agent", "start", "task", "project", "workspace"],
    routeKind: "none",
  },
  {
    id: "settings",
    title: "Settings",
    icon: "settings",
    keywords: ["settings", "preferences", "config", "configuration"],
    routeKind: "settings",
  },
];

function matchesActionQuery(query: string, action: CommandCenterActionDefinition): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  if (action.title.toLowerCase().includes(normalized)) {
    return true;
  }
  return action.keywords.some((keyword) => keyword.includes(normalized));
}

export interface CommandCenterActionItem {
  kind: "action";
  id: string;
  title: string;
  icon?: "plus" | "settings";
  run?: () => void;
  route?: Href;
  shortcutKeys?: ShortcutKey[][];
}

export type CommandCenterItem =
  | {
      kind: "action";
      action: CommandCenterActionItem;
    }
  | {
      kind: "agent";
      agent: AggregatedAgent;
    };

function resolveActionShortcutKeys(
  actionId: string | undefined,
  overrides: Record<string, string>,
): ShortcutKey[][] | undefined {
  if (!actionId) return undefined;
  const isMac = getShortcutOs() === "mac";
  const isDesktopApp = getIsElectronRuntime();
  const platform = { isMac, isDesktop: isDesktopApp };
  const bindingId = getBindingIdForAction(actionId, platform);
  if (!bindingId) return undefined;
  const override = overrides[bindingId];
  if (override) return chordStringToShortcutKeys(override);
  const defaultKeys = getDefaultKeysForAction(actionId, platform);
  return defaultKeys ? [defaultKeys] : undefined;
}

// Index only known sessions and already open tabs. Search never reads the file system.
function workspaceCommands(
  labels: Map<string, string>,
  agents: AggregatedAgent[],
  panes: TmuxAgentOrPane[],
): CommandCenterActionItem[] {
  const layout = useWorkspaceLayoutStore.getState();
  const commands: (CommandCenterActionItem & { time: number })[] = [];
  const activity = new Map<string, number>();
  for (const agent of agents) {
    const key = [agent.serverId, agent.cwd].join("\0");
    activity.set(key, Math.max(activity.get(key) ?? 0, agent.lastActivityAt.getTime()));
  }
  for (const [serverId, session] of Object.entries(useSessionStore.getState().sessions)) {
    for (const workspace of session.workspaces?.values() ?? []) {
      const workspaceId = workspace.id;
      const key = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
      if (!key) continue;
      const route = buildHostWorkspaceRoute(serverId, workspaceId);
      const source = [
        labels.get(serverId) ?? serverId,
        workspace.projectDisplayName,
        workspace.name,
      ].join(" · ");
      const tabs = layout.getWorkspaceTabs(key);
      let last = activity.get([serverId, workspace.workspaceDirectory].join("\0")) ?? 0;
      for (const { target, tabId, createdAt } of tabs) {
        last = Math.max(last, createdAt);
        if (target.kind !== "terminal" && target.kind !== "file" && target.kind !== "draft")
          continue;
        const title =
          target.kind === "file"
            ? target.path
            : target.kind === "terminal"
              ? "Terminal " + target.terminalId
              : "Draft";
        commands.push({
          kind: "action",
          id: "tab:" + key + ":" + tabId,
          title: title + " · " + source,
          time: createdAt,
          run: () => {
            layout.focusTab(key, tabId);
            router.navigate(route);
          },
        });
      }
      commands.push({
        kind: "action",
        id: "workspace:" + key,
        title: "Workspace · " + source + " · " + workspace.workspaceDirectory,
        time: last,
        run: () => router.navigate(route),
      });
    }
  }
  for (const pane of panes) {
    commands.push({
      kind: "action",
      id: "tmux:" + pane.serverId + ":" + pane.paneId,
      title: [
        "tmux",
        pane.sessionName,
        pane.windowName,
        pane.paneId,
        pane.serverLabel,
        pane.workingDir,
      ].join(" · "),
      time: (pane.lastContentChange ?? 0) * 1000,
      run: () => {
        useTmuxAgentStore.getState().setSelectedAgent(pane);
        router.push("/tmux-pane-xterm");
      },
    });
  }
  return commands.sort((a, b) => b.time - a.time);
}

function captureLocation(pathname: string): CommandCenterActionItem {
  const location = parseHostWorkspaceRouteFromPathname(pathname);
  const key = location && buildWorkspaceTabPersistenceKey(location);
  const layout = key && useWorkspaceLayoutStore.getState().layoutByWorkspace[key];
  const tab = layout && findPaneById(layout.root, layout.focusedPaneId)?.focusedTabId;
  const pane =
    (pathname === "/tmux-pane" || pathname === "/tmux-pane-xterm") &&
    useTmuxAgentStore.getState().selectedAgent;
  return {
    kind: "action",
    id: "return",
    title: "Back to previous location",
    run: () => {
      if (key && tab) useWorkspaceLayoutStore.getState().focusTab(key, tab);
      if (pane) useTmuxAgentStore.getState().setSelectedAgent(pane);
      router.navigate(pathname as Href);
    },
  };
}

export function useCommandCenter() {
  const pathname = usePathname();
  const [previous, setPrevious] = useState<CommandCenterActionItem | null>(null);
  const routeActiveServerId = useActiveServerId();
  const { overrides } = useKeyboardShortcutOverrides();
  const open = useKeyboardShortcutsStore((s) => s.commandCenterOpen);
  const setOpen = useKeyboardShortcutsStore((s) => s.setCommandCenterOpen);
  const inputRef = useRef<TextInputInstance>(null);
  const didNavigateRef = useRef(false);
  const prevOpenRef = useRef(open);
  const activeIndexRef = useRef(0);
  const itemsRef = useRef<CommandCenterItem[]>([]);
  const handleCloseRef = useRef<() => void>(() => undefined);
  const handleSelectItemRef = useRef<(item: CommandCenterItem) => void>(() => undefined);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const activeServerId = open ? routeActiveServerId : null;

  const { agents } = useAggregatedAgents();
  const tmux = useAggregatedTmuxAgents({ enabled: open });
  const hosts = useHosts();
  const destinations = useMemo(
    () =>
      open
        ? workspaceCommands(new Map(hosts.map((host) => [host.serverId, host.label])), agents, [
            ...tmux.agents,
            ...tmux.otherPanes,
          ])
        : [],
    [open, hosts, agents, tmux.agents, tmux.otherPanes],
  );

  const agentResults = useMemo(() => {
    if (!open || agents.length === 0) {
      return EMPTY_AGENTS;
    }
    const filtered = agents.filter((agent) => isMatch(agent, query));
    filtered.sort(sortAgents);
    return filtered;
  }, [agents, open, query]);

  const settingsRoute = useMemo<Href>(() => {
    return buildSettingsRoute();
  }, []);

  const actionItems = useMemo(() => {
    if (!open) {
      return EMPTY_ACTION_ITEMS;
    }
    const actions = COMMAND_CENTER_ACTIONS.filter((action) =>
      matchesActionQuery(query, action),
    ).map<CommandCenterActionItem>((action) => ({
      kind: "action",
      id: action.id,
      title: action.title,
      icon: action.icon,
      route: action.routeKind === "settings" ? settingsRoute : undefined,
      shortcutKeys: resolveActionShortcutKeys(action.actionId, overrides),
    }));
    const q = query.trim().toLowerCase();
    if (!q && previous) actions.unshift(previous);
    return actions.concat(
      q
        ? destinations.filter((item) => item.title.toLowerCase().includes(q))
        : destinations.slice(0, 4),
    );
  }, [open, query, settingsRoute, overrides, destinations, previous]);

  const items = useMemo(() => {
    if (!open) {
      return EMPTY_COMMAND_CENTER_ITEMS;
    }
    const next: CommandCenterItem[] = [];
    for (const action of actionItems) {
      next.push({
        kind: "action",
        action,
      });
    }
    for (const agent of agentResults) {
      next.push({
        kind: "agent",
        agent,
      });
    }
    return next;
  }, [actionItems, agentResults, open]);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  const handleSelectAgent = useCallback(
    (agent: AggregatedAgent) => {
      didNavigateRef.current = true;

      // Don't restore focus back to the prior element after we navigate.
      clearCommandCenterFocusRestoreElement();
      setOpen(false);
      const workspaceId = resolveWorkspaceIdByExecutionDirectory({
        workspaces: useSessionStore.getState().sessions[agent.serverId]?.workspaces?.values(),
        workspaceDirectory: agent.cwd,
      });
      if (!workspaceId) {
        router.navigate(buildHostAgentDetailRoute(agent.serverId, agent.id) as Href);
        return;
      }
      const route = prepareWorkspaceTab({
        serverId: agent.serverId,
        workspaceId,
        target: { kind: "agent", agentId: agent.id },
      });
      router.navigate(route);
    },
    [setOpen],
  );

  const newAgentAction = useNewAgentAction(activeServerId);

  const handleSelectAction = useCallback(
    (action: CommandCenterActionItem) => {
      clearCommandCenterFocusRestoreElement();
      setOpen(false);
      if (action.run) {
        didNavigateRef.current = true;
        action.run();
        return;
      }
      if (action.id === "new-agent") {
        void newAgentAction();
        return;
      }
      if (!action.route) {
        return;
      }
      didNavigateRef.current = true;
      router.push(action.route);
    },
    [newAgentAction, setOpen],
  );

  const handleSelectItem = useCallback(
    (item: CommandCenterItem) => {
      setPrevious(captureLocation(pathname));
      if (item.kind === "action") {
        handleSelectAction(item.action);
        return;
      }
      handleSelectAgent(item.agent);
    },
    [handleSelectAction, handleSelectAgent, pathname],
  );

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    handleCloseRef.current = handleClose;
  }, [handleClose]);

  useEffect(() => {
    handleSelectItemRef.current = handleSelectItem;
  }, [handleSelectItem]);

  useEffect(() => {
    const prevOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- initialization: reset command center state when closing
      setQuery("");
      setActiveIndex(0);

      if (prevOpen && !didNavigateRef.current) {
        const el = takeCommandCenterFocusRestoreElement();
        const isFocused = () =>
          Boolean(el) && typeof document !== "undefined" && document.activeElement === el;

        const cancel = focusWithRetries({
          focus: () => el?.focus(),
          isFocused,
          onTimeout: () => {
            keyboardActionDispatcher.dispatch({
              id: "message-input.focus",
              scope: "message-input",
            });
          },
        });
        return cancel;
      }

      return;
    }

    didNavigateRef.current = false;

    const id = setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (activeIndex >= items.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- bounds clamp after items list changes
      setActiveIndex(items.length > 0 ? items.length - 1 : 0);
    }
  }, [activeIndex, items.length, open]);

  useEffect(() => {
    if (!open) return;

    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const currentItems = itemsRef.current;
      const key = event.key;
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Enter" && key !== "Escape") {
        return;
      }

      if (key === "Escape") {
        event.preventDefault();
        handleCloseRef.current();
        return;
      }

      if (key === "Enter") {
        if (currentItems.length === 0) return;
        event.preventDefault();
        const index = Math.max(0, Math.min(activeIndexRef.current, currentItems.length - 1));
        handleSelectItemRef.current(currentItems[index]!);
        return;
      }

      if (key === "ArrowDown" || key === "ArrowUp") {
        if (currentItems.length === 0) return;
        event.preventDefault();
        setActiveIndex((current) => {
          const delta = key === "ArrowDown" ? 1 : -1;
          const next = current + delta;
          if (next < 0) return currentItems.length - 1;
          if (next >= currentItems.length) return 0;
          return next;
        });
      }
    };

    // react-native-web can stop propagation on key events, so listen in capture phase.
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [open]);

  return {
    open,
    inputRef,
    query,
    setQuery: (value: string) => {
      setQuery(value);
      setActiveIndex(0);
    },
    activeIndex,
    setActiveIndex,
    items,
    handleClose,
    handleSelectItem,
  };
}
