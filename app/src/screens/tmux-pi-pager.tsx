import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";

const PAGE_ACTIONS = [
  { key: "PageUp", id: "older", label: "↑ Earlier" },
  { key: "PageDown", id: "newer", label: "↓ Newer" },
  { key: "C-End", id: "latest", label: "Latest" },
] as const;
export type PageKey = typeof PAGE_ACTIONS[number]["key"];

interface Props {
  children: React.ReactElement;
  onPage: (key: PageKey) => Promise<void>;
  disabled: boolean;
  selectMode: boolean;
  edges: () => { top: boolean; bottom: boolean } | null;
  resume: () => void;
  refetch: () => void;
}

// A normal tmux scrollback read is local. Pi owns its fullscreen transcript,
// so crossing pages is an explicit, guarded input to the shared pane.
export function TmuxPiPager({ children, onPage, disabled, selectMode, edges, resume, refetch }: Props) {
  const pull = useRef<{ y: number; x: number; top: boolean; bottom: boolean } | null>(null);
  const paging = useRef(false);
  const redraw = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      clearTimeout(redraw.current);
    };
  }, []);
  const canPage = !selectMode && !disabled;

  async function page(key: PageKey) {
    if (!canPage || paging.current) return;
    paging.current = true;
    try {
      // A paused frame would otherwise hide the new Pi screen indefinitely.
      resume();
      await onPage(key);
      // The key receipt can precede Pi's redraw. Re-read once even with
      // Auto off, without replaying the key or changing the refresh setting.
      clearTimeout(redraw.current);
      if (active.current) redraw.current = setTimeout(refetch, 250);
    } finally {
      paging.current = false;
    }
  }

  // Only a new pull at an edge pages the shared transcript. Scrolling to
  // the edge, momentum and restored offsets never send terminal input.
  function startPull(x: number, y: number) {
    const edge = canPage ? edges() : null;
    pull.current = edge ? { x, y, ...edge } : null;
  }

  function finishPull(x: number, y: number) {
    const start = pull.current;
    pull.current = null;
    if (!start) return;
    const dy = y - start.y;
    if (Math.abs(dy) < 56 || Math.abs(dy) < Math.abs(x - start.x)) return;
    if (dy > 0 && start.top) void page("PageUp");
    if (dy < 0 && start.bottom) void page("PageDown");
  }

  // Keep the native recognizer attached as polling updates the frame.
  const [nativePull] = useState(createNativePull);
  useLayoutEffect(() => {
    if (!nativePull) return;
    nativePull.onBegin = startPull;
    nativePull.onEnd = finishPull;
    nativePull.cancel = () => { pull.current = null; };
    return () => {
      nativePull.onBegin = nativePull.onEnd = nativePull.cancel = undefined;
    };
  });

  function webTouch(event: GestureResponderEvent, start: boolean) {
    const { changedTouches, touches } = event.nativeEvent;
    const point = changedTouches?.[0];
    if (!point || touches.length !== (start ? 1 : 0)) {
      pull.current = null;
      return;
    }
    if (start) startPull(point.pageX, point.pageY);
    else finishPull(point.pageX, point.pageY);
  }

  return (
    <>
      {!selectMode && (
        <View style={styles.pager} testID="tmux-pi-pager">
          <Text style={styles.pagerTitle}>Pi</Text>
          {PAGE_ACTIONS.map((action) => (
            <Pressable key={action.key} testID={"tmux-page-" + action.id}
              accessibilityRole="button" accessibilityLabel={"Pi transcript " + action.label}
              disabled={!canPage} onPress={() => void page(action.key)}
              style={({ pressed }) => [styles.page, (!canPage || pressed) && { opacity: 0.5 }]}
            >
              <Text style={styles.pageLabel}>{action.label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {nativePull ? <GestureDetector gesture={nativePull.gesture}>{children}</GestureDetector> : (
        <View style={styles.web} onTouchStart={(e) => webTouch(e, true)}
          onTouchEnd={(e) => webTouch(e, false)} onTouchCancel={() => { pull.current = null; }}>
          {children}
        </View>
      )}
    </>
  );
}

// Android's ScrollView cancels JS touches after intercepting a drag.
// Observe the same gesture in screen coordinates outside the inverted list.
function createNativePull() {
  if (Platform.OS === "web") return null;
  type Point = (x: number, y: number) => void;
  const handlers: { onBegin?: Point; onEnd?: Point; cancel?: () => void } = {};
  const gesture = Gesture.Simultaneous(
    Gesture.Native(),
    Gesture.Pan().runOnJS(true).maxPointers(1).activeOffsetY([-10, 10])
      .onBegin((e) => handlers.onBegin?.(e.absoluteX, e.absoluteY))
      .onEnd((e, success) => {
        if (success && e.numberOfPointers <= 1) handlers.onEnd?.(e.absoluteX, e.absoluteY);
      })
      .onFinalize(() => handlers.cancel?.()),
  );
  return Object.assign(handlers, { gesture });
}

const styles = StyleSheet.create((theme) => ({
  web: { flex: 1, minHeight: 0 },
  pager: {
    flexDirection: "row", alignItems: "center", backgroundColor: theme.colors.surface0,
    borderBottomColor: theme.colors.border, borderBottomWidth: 1, paddingHorizontal: 8,
  },
  pagerTitle: { color: theme.colors.foregroundMuted, fontWeight: "600", fontSize: 13, paddingHorizontal: 8 },
  page: { flex: 1, minHeight: 42, alignItems: "center", justifyContent: "center" },
  pageLabel: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
}));
