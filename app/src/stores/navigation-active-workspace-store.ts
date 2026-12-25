import AsyncStorage from "@react-native-async-storage/async-storage";
import { useMemo, useSyncExternalStore } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/shim/with-selector";
import {
  buildHostWorkspaceRoute,
  decodeWorkspaceIdFromPathSegment,
  parseHostWorkspaceRouteFromPathname,
} from "@/utils/host-routes";
import { isWeb } from "@/constants/platform";

export interface ActiveWorkspaceSelection {
  serverId: string;
  workspaceId: string;
}

interface ActivateWorkspaceSelectionOptions {
  updateBrowserHistory?: boolean;
  historyMode?: "push" | "replace";
}

interface NavigationRouteParams {
  serverId?: string | string[];
  workspaceId?: string | string[];
}

interface NavigationRouteLike {
  params?: NavigationRouteParams | null;
  path?: string | null;
}

type NavigationWorkspaceRouteState =
  | { kind: "workspace"; selection: ActiveWorkspaceSelection }
  | { kind: "nonWorkspace" }
  | { kind: "unknown" };

interface NavigationObserverRef {
  current: {
    getCurrentRoute(): NavigationRouteLike | null | undefined;
  } | null;
}

const LAST_WORKSPACE_ROUTE_SELECTION_STORAGE_KEY = "solo:last-workspace-route-selection";
const LAST_ROUTE_STORAGE_KEY = "solo:last-route";
const NON_RESTORABLE_ROUTE_PATHS = new Set(["", "/", "/welcome", "/pair-scan"]);

let snapshot: ActiveWorkspaceSelection | null = null;
let lastWorkspaceRouteSelection: ActiveWorkspaceSelection | null = null;
let isLastWorkspaceRouteSelectionLoaded = false;
let lastWorkspaceRouteSelectionRevision = 0;
let lastWorkspaceRouteSelectionHydrationPromise: Promise<void> | null = null;
let nextWorkspaceRouteSelectionOverride: ActiveWorkspaceSelection | null = null;
let lastRoute: string | null = null;
let lastRouteRevision = 0;
let lastRouteHydrationPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ActiveWorkspaceSelection | null {
  return snapshot;
}

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function emitIfChanged(next: ActiveWorkspaceSelection | null) {
  if (snapshot?.serverId === next?.serverId && snapshot?.workspaceId === next?.workspaceId) {
    return;
  }
  snapshot = next;
  notifyListeners();
}

function parseStoredLastWorkspaceRouteSelection(
  stored: string | null,
): ActiveWorkspaceSelection | null {
  if (!stored) {
    return null;
  }

  try {
    return normalizeActiveWorkspaceSelection(JSON.parse(stored));
  } catch {
    return null;
  }
}

function normalizeActiveWorkspaceSelection(input: unknown): ActiveWorkspaceSelection | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }

  const selection = input as Record<string, unknown>;
  const serverId = typeof selection.serverId === "string" ? selection.serverId.trim() : "";
  const workspaceId = typeof selection.workspaceId === "string" ? selection.workspaceId.trim() : "";

  if (!serverId || !workspaceId) {
    return null;
  }

  return { serverId, workspaceId };
}

function persistLastWorkspaceRouteSelection(next: ActiveWorkspaceSelection) {
  void AsyncStorage.setItem(LAST_WORKSPACE_ROUTE_SELECTION_STORAGE_KEY, JSON.stringify(next)).catch(
    () => {},
  );
}

function setLastWorkspaceRouteSelection(next: ActiveWorkspaceSelection) {
  const normalized = normalizeActiveWorkspaceSelection(next);
  if (!normalized) {
    return;
  }

  if (
    lastWorkspaceRouteSelection?.serverId === normalized.serverId &&
    lastWorkspaceRouteSelection.workspaceId === normalized.workspaceId
  ) {
    return;
  }

  lastWorkspaceRouteSelectionRevision += 1;
  lastWorkspaceRouteSelection = normalized;
  persistLastWorkspaceRouteSelection(normalized);
}

async function readLastWorkspaceRouteSelectionFromStorage(hydrationRevision: number) {
  try {
    const stored = await AsyncStorage.getItem(LAST_WORKSPACE_ROUTE_SELECTION_STORAGE_KEY);
    if (lastWorkspaceRouteSelectionRevision === hydrationRevision) {
      lastWorkspaceRouteSelection = parseStoredLastWorkspaceRouteSelection(stored);
    }
  } catch {
    if (lastWorkspaceRouteSelectionRevision === hydrationRevision) {
      lastWorkspaceRouteSelection = null;
    }
  } finally {
    isLastWorkspaceRouteSelectionLoaded = true;
    notifyListeners();
  }
}

function sanitizeStoredLastRoute(stored: string | null): string | null {
  if (typeof stored !== "string") {
    return null;
  }
  const trimmed = stored.trim();
  if (!trimmed.startsWith("/") || NON_RESTORABLE_ROUTE_PATHS.has(trimmed)) {
    return null;
  }
  return trimmed;
}

function persistLastNavigationRoute(next: string) {
  const normalized = next.trim();
  if (NON_RESTORABLE_ROUTE_PATHS.has(normalized) || lastRoute === normalized) {
    return;
  }

  lastRoute = normalized;
  lastRouteRevision += 1;
  void AsyncStorage.setItem(LAST_ROUTE_STORAGE_KEY, normalized).catch(() => {});
}

async function readLastNavigationRouteFromStorage(hydrationRevision: number) {
  try {
    const stored = await AsyncStorage.getItem(LAST_ROUTE_STORAGE_KEY);
    if (lastRouteRevision === hydrationRevision) {
      lastRoute = sanitizeStoredLastRoute(stored);
    }
  } catch {
    if (lastRouteRevision === hydrationRevision) {
      lastRoute = null;
    }
  }
}

function getBrowserLocationWorkspace(): ActiveWorkspaceSelection | null {
  if (!isWeb || typeof window === "undefined") {
    return null;
  }
  return parseHostWorkspaceRouteFromPathname(window.location.pathname);
}

function writeBrowserWorkspaceUrl(
  next: ActiveWorkspaceSelection,
  options: ActivateWorkspaceSelectionOptions,
) {
  if (!options.updateBrowserHistory || !isWeb || typeof window === "undefined") {
    return;
  }

  const nextPath = buildHostWorkspaceRoute(next.serverId, next.workspaceId);
  const currentUrl = new URL(window.location.href);
  if (currentUrl.pathname === nextPath && !currentUrl.search && !currentUrl.hash) {
    return;
  }

  const nextUrl = new URL(nextPath, window.location.origin);
  const mode = options.historyMode ?? "push";
  if (mode === "replace") {
    window.history.replaceState(null, "", nextUrl.toString());
    return;
  }
  window.history.pushState(null, "", nextUrl.toString());
}

function extractActiveWorkspaceFromRoute(
  route: NavigationRouteLike | null | undefined,
): ActiveWorkspaceSelection | null {
  if (!route) {
    return null;
  }

  if (typeof route.path === "string") {
    const parsed = parseHostWorkspaceRouteFromPathname(route.path);
    if (parsed) {
      return parsed;
    }
  }

  const serverValue = Array.isArray(route.params?.serverId)
    ? route.params.serverId[0]
    : route.params?.serverId;
  const workspaceValue = Array.isArray(route.params?.workspaceId)
    ? route.params.workspaceId[0]
    : route.params?.workspaceId;
  const serverId = typeof serverValue === "string" ? serverValue.trim() : "";
  const workspaceId =
    typeof workspaceValue === "string"
      ? (decodeWorkspaceIdFromPathSegment(workspaceValue) ?? "")
      : "";

  if (!serverId || !workspaceId) {
    return null;
  }

  return { serverId, workspaceId };
}

function classifyNavigationWorkspaceRoute(
  route: NavigationRouteLike | null | undefined,
): NavigationWorkspaceRouteState {
  if (!route) {
    return { kind: "unknown" };
  }

  if (typeof route.path === "string") {
    const selection = parseHostWorkspaceRouteFromPathname(route.path);
    if (selection) {
      return { kind: "workspace", selection };
    }
    return { kind: "nonWorkspace" };
  }

  const selection = extractActiveWorkspaceFromRoute(route);
  if (selection) {
    return { kind: "workspace", selection };
  }

  return { kind: "unknown" };
}

function getActiveWorkspaceForNavigationSync(
  route: NavigationRouteLike | null | undefined,
): ActiveWorkspaceSelection | null {
  const routeState = classifyNavigationWorkspaceRoute(route);
  if (routeState.kind === "workspace") {
    const browserWorkspace = getBrowserLocationWorkspace();
    return browserWorkspace ?? routeState.selection;
  }

  if (routeState.kind === "nonWorkspace") {
    return null;
  }

  return getBrowserLocationWorkspace();
}

export function syncNavigationActiveWorkspace(navigationRef: NavigationObserverRef) {
  const route = navigationRef.current?.getCurrentRoute();
  const routeState = classifyNavigationWorkspaceRoute(route);
  if (routeState.kind === "workspace") {
    setLastWorkspaceRouteSelection(routeState.selection);
    if (nextWorkspaceRouteSelectionOverride) {
      const overrideSelection = nextWorkspaceRouteSelectionOverride;
      nextWorkspaceRouteSelectionOverride = null;
      persistLastNavigationRoute(
        buildHostWorkspaceRoute(overrideSelection.serverId, overrideSelection.workspaceId),
      );
      emitIfChanged(overrideSelection);
      return;
    }
    const effectiveSelection = getBrowserLocationWorkspace() ?? routeState.selection;
    persistLastNavigationRoute(
      buildHostWorkspaceRoute(effectiveSelection.serverId, effectiveSelection.workspaceId),
    );
  } else if (routeState.kind === "nonWorkspace" && typeof route?.path === "string") {
    persistLastNavigationRoute(route.path);
  }
  emitIfChanged(getActiveWorkspaceForNavigationSync(route));
}

export function activateNavigationWorkspaceSelection(
  next: ActiveWorkspaceSelection,
  options: ActivateWorkspaceSelectionOptions = {},
) {
  writeBrowserWorkspaceUrl(next, options);
  persistLastNavigationRoute(buildHostWorkspaceRoute(next.serverId, next.workspaceId));
  emitIfChanged(next);
}

export function getNavigationActiveWorkspaceSelection(): ActiveWorkspaceSelection | null {
  return getSnapshot();
}

export function getLastNavigationWorkspaceRouteSelection(): ActiveWorkspaceSelection | null {
  return lastWorkspaceRouteSelection;
}

export function getLastNavigationRoute(): string | null {
  return lastRoute;
}

export function hydrateLastNavigationRoute(): Promise<void> {
  if (lastRouteHydrationPromise) {
    return lastRouteHydrationPromise;
  }

  const hydrationRevision = lastRouteRevision;
  lastRouteHydrationPromise = readLastNavigationRouteFromStorage(hydrationRevision);

  return lastRouteHydrationPromise;
}

export function getIsLastNavigationWorkspaceRouteSelectionLoaded(): boolean {
  return isLastWorkspaceRouteSelectionLoaded;
}

export function hydrateLastNavigationWorkspaceRouteSelection(): Promise<void> {
  if (lastWorkspaceRouteSelectionHydrationPromise) {
    return lastWorkspaceRouteSelectionHydrationPromise;
  }

  const hydrationRevision = lastWorkspaceRouteSelectionRevision;
  lastWorkspaceRouteSelectionHydrationPromise =
    readLastWorkspaceRouteSelectionFromStorage(hydrationRevision);

  return lastWorkspaceRouteSelectionHydrationPromise;
}

export function overrideNextNavigationWorkspaceRouteSelection(next: ActiveWorkspaceSelection) {
  nextWorkspaceRouteSelectionOverride = next;
}

export function syncBrowserActiveWorkspaceFromLocation() {
  emitIfChanged(getBrowserLocationWorkspace());
}

export function addBrowserActiveWorkspaceLocationListener(): () => void {
  if (!isWeb || typeof window === "undefined") {
    return () => {};
  }

  const handlePopState = () => {
    syncBrowserActiveWorkspaceFromLocation();
  };
  window.addEventListener("popstate", handlePopState);
  return () => {
    window.removeEventListener("popstate", handlePopState);
  };
}

export function useNavigationActiveWorkspaceSelection(): ActiveWorkspaceSelection | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useLastNavigationWorkspaceRouteSelection(): ActiveWorkspaceSelection | null {
  return useSyncExternalStore(
    subscribe,
    getLastNavigationWorkspaceRouteSelection,
    getLastNavigationWorkspaceRouteSelection,
  );
}

export function useIsLastNavigationWorkspaceRouteSelectionLoaded(): boolean {
  return useSyncExternalStore(
    subscribe,
    getIsLastNavigationWorkspaceRouteSelectionLoaded,
    getIsLastNavigationWorkspaceRouteSelectionLoaded,
  );
}

export function useIsNavigationWorkspaceSelected(input: {
  serverId: string | null;
  workspaceId: string | null;
  enabled?: boolean;
}): boolean {
  const enabled = input.enabled !== false;
  return useSyncExternalStoreWithSelector(
    subscribe,
    getSnapshot,
    getSnapshot,
    (selection) =>
      enabled &&
      Boolean(input.serverId) &&
      Boolean(input.workspaceId) &&
      selection?.serverId === input.serverId &&
      selection.workspaceId === input.workspaceId,
    Object.is,
  );
}

void hydrateLastNavigationWorkspaceRouteSelection();
void hydrateLastNavigationRoute();

export function useIsNavigationProjectActive(input: {
  serverId: string | null;
  workspaceIds: readonly string[];
  enabled?: boolean;
}): boolean {
  const enabled = input.enabled !== false;
  const workspaceIdsKey = input.workspaceIds.join("\0");
  const workspaceIdSet = useMemo(() => {
    void workspaceIdsKey;
    return new Set(input.workspaceIds);
  }, [input.workspaceIds, workspaceIdsKey]);

  return useSyncExternalStoreWithSelector(
    subscribe,
    getSnapshot,
    getSnapshot,
    (selection) =>
      enabled &&
      Boolean(input.serverId) &&
      selection?.serverId === input.serverId &&
      workspaceIdSet.has(selection.workspaceId),
    Object.is,
  );
}
