import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  FlatList, Platform, Pressable, Text, View,
  type ListRenderItemInfo, type NativeScrollEvent, type NativeSyntheticEvent,
} from "react-native";
import { TmuxPiPager, type PageKey } from "./tmux-pi-pager";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ArrowDownToLine } from "lucide-react-native";
import { moveAnchor, restoreOffset, shouldFollowGrowth, type ReadingAnchor } from "./tmux-scroll-restore";
import { AnsiTextLine } from "@/components/ansi-text-line";
import { TmuxPaneLoading } from "@/components/tmux-pane-loading";
import type { TmuxCapturePaneResult } from "@/hooks/use-tmux-capture-pane";
import { useTmuxRecoveryStore, type PaneDraft } from "@/stores/tmux-recovery-store";
import { splitSegmentsByLine } from "@/utils/ansi-line-splitter";
import { parseAnsi, type AnsiSegment } from "@/utils/ansi-parser";

const INVERTED = Platform.OS !== "web";
const EDGE = 20;
const lineKey = (_: AnsiSegment[], index: number) => String(index);

function pagingBlocked(capture: TmuxCapturePaneResult, disabled?: boolean) {
  return Boolean(disabled || !capture.content || capture.error);
}

function savePosition(key: string, offset: number, lines: number, following: boolean) {
  const store = useTmuxRecoveryStore.getState();
  const saved = store.drafts[key]?.scroll;
  if (following && !saved) return;
  if (!following && saved?.offset === offset && saved.lines === lines && saved.fromEnd === INVERTED) return;
  store.update(key, { scroll: following ? null : { offset, lines, fromEnd: INVERTED } });
}

interface Props {
  onPage?: (key: PageKey) => Promise<void>;
  pageDisabled?: boolean;
  capture: TmuxCapturePaneResult;
  identity: string;
  savedScroll: PaneDraft["scroll"];
  terminalColors: { foreground: string; background: string; [key: string]: string };
  selectMode: boolean;
  inputHidden?: boolean;
}

export const TmuxPaneOutput = React.memo(function TmuxPaneOutput({
  capture, identity, savedScroll, terminalColors, selectMode, onPage, pageDisabled, inputHidden,
}: Props) {
  const { theme } = useUnistyles();
  const { content, isLoading, isLoadingMore, error, scrollbackLines, hasMoreHistory, loadMoreHistory } = capture;
  const list = useRef<FlatList<AnsiSegment[]>>(null);
  const [reading, setReading] = useState<{ frame: string; depth: number } | null>(null);
  const restore = useRef(savedScroll);
  const viewport = useRef({ height: 0, contentHeight: 0, following: !savedScroll, offset: 0 });
  const pageRequested = useRef(false);
  const oldDragOffset = useRef<number | null>(null);
  const prepend = useRef<ReadingAnchor | null>(null);

  // Keep the reader's frame fixed while the agent redraws its terminal.
  // Only an explicit request for older lines should replace a paused frame.
  if (reading && reading.depth !== scrollbackLines && !isLoadingMore && !error) {
    setReading({ frame: content, depth: scrollbackLines });
  }
  const paused = Boolean(reading) && !onPage;
  const { setReadingHistory } = capture;
  React.useEffect(() => { setReadingHistory?.(paused, Boolean(inputHidden)); }, [setReadingHistory, paused, inputHidden]);
  const visible = reading?.frame ?? content;
  const lines = useMemo(() => {
    if (!visible) return [];
    const rows = splitSegmentsByLine(parseAnsi(visible));
    // capture-pane terminates the last row with a newline.
    if (rows.at(-1)?.length === 0) rows.pop();
    return INVERTED ? rows.reverse() : rows;
  }, [visible]);
  const textStyle = useMemo(() => ({
    ...styles.contentText, color: terminalColors.foreground,
  }), [terminalColors.foreground]);
  const renderLine = useCallback(({ item }: ListRenderItemInfo<AnsiSegment[]>) => (
    <AnsiTextLine segments={item} style={textStyle} terminalColors={terminalColors} selectable={selectMode} />
  ), [textStyle, terminalColors, selectMode]);

  // Native inverted lists start at the newest line. No imperative scrolling
  // is needed on refresh, keyboard resize, or changes to the height of a row.
  // Web keeps DOM order for text selection and follows measured size changes.
  const layout = useCallback((height?: number, contentHeight?: number, reachedEnd = false) => {
    const view = viewport.current;
    const anchor = prepend.current;
    if (height !== undefined) view.height = height;
    if (contentHeight !== undefined) view.contentHeight = contentHeight;
    if (!view.height || !view.contentHeight || !content) return;
    const end = Math.max(0, view.contentHeight - view.height);
    const saved = restore.current;
    if (saved) {
      const target = restoreOffset(saved, end, INVERTED, reachedEnd);
      if (target === null) {
        list.current?.scrollToOffset({ offset: end, animated: false });
        return;
      }
      restore.current = null;
      view.offset = target;
      view.following = (INVERTED ? view.offset : end - view.offset) <= EDGE;
      if (!view.following) setReading({ frame: content, depth: scrollbackLines });
    } else if (INVERTED) {
      return;
    } else if (view.following) {
      view.offset = end;
    } else if (anchor && scrollbackLines !== anchor.depth && !isLoadingMore && contentHeight !== undefined) {
      // Web measures the prepended rows in batches. Apply each correction
      // relative to the same anchor, independent of intermediate scroll events.
      view.offset = anchor.offset + Math.max(0, contentHeight - anchor.height);
    } else {
      return;
    }
    list.current?.scrollToOffset({ offset: view.offset, animated: false });
  }, [content, scrollbackLines, isLoadingMore]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (selectMode || !content || restore.current) return;
    // An end-drag event for the old page can arrive after a jump. It must
    // not freeze the old frame again while the next capture is on its way.
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const offset = Math.max(0, contentOffset.y);
    if (oldDragOffset.current !== null) {
      // Web synthesizes another onScroll for the same position after 100ms.
      // Native has an explicit begin-drag event instead.
      if (INVERTED || Math.abs(offset - oldDragOffset.current) <= 2) return;
      oldDragOffset.current = null;
    }
    const remaining = contentSize.height - layoutMeasurement.height - offset;
    const atBottom = (INVERTED ? offset : remaining) <= EDGE;
    const atTop = (INVERTED ? remaining : offset) <= EDGE;
    const view = viewport.current;
    if (shouldFollowGrowth(view, offset, contentSize.height, INVERTED)) {
      layout(layoutMeasurement.height, contentSize.height);
      return;
    }
    view.height = layoutMeasurement.height;
    view.contentHeight = contentSize.height;
    view.following = atBottom;
    const depth = isLoadingMore ? prepend.current?.depth ?? scrollbackLines : scrollbackLines;
    prepend.current = moveAnchor(prepend.current, isLoadingMore, view.offset, offset, atBottom);
    view.offset = offset;
    setReading((prev) => atBottom ? null : prev ?? { frame: content, depth });
    savePosition(identity, offset, depth, atBottom);
    if (!atTop) pageRequested.current = false;
    if (!onPage && atTop && !atBottom && !isLoadingMore && hasMoreHistory && !pageRequested.current) {
      pageRequested.current = true;
      prepend.current = { depth: scrollbackLines, height: contentSize.height, offset };
      loadMoreHistory();
    }
  }, [content, identity, selectMode, isLoadingMore, scrollbackLines, hasMoreHistory, loadMoreHistory, onPage, layout]);

  function jumpToLatest() {
    restore.current = null;
    oldDragOffset.current = viewport.current.offset;
    const { contentHeight, height } = viewport.current;
    const offset = INVERTED ? 0 : Math.max(0, contentHeight - height);
    viewport.current.offset = offset;
    viewport.current.following = true;
    if (!isLoadingMore) prepend.current = null;
    setReading(null);
    useTmuxRecoveryStore.getState().update(identity, { scroll: null });
    list.current?.scrollToOffset({ offset, animated: false });
  }

  function readEdges() {
    const { offset, contentHeight, height } = viewport.current;
    if (!height || !contentHeight || restore.current) return null;
    const remaining = contentHeight - height - offset;
    return {
      top: (INVERTED ? remaining : offset) <= EDGE,
      bottom: (INVERTED ? offset : remaining) <= EDGE,
    };
  }

  const output = (
    <FlatList
      ref={list}
      testID="tmux-pane-scroll"
      style={[styles.scroll, { backgroundColor: terminalColors.background }]}
      contentContainerStyle={styles.content}
      inverted={INVERTED}
      data={lines}
      renderItem={renderLine}
      keyExtractor={lineKey}
      keyboardShouldPersistTaps="handled"
      scrollEnabled={!selectMode}
      onScroll={onScroll}
      onMomentumScrollEnd={onScroll}
      onScrollEndDrag={onScroll}
      onScrollBeginDrag={() => { restore.current = null; oldDragOffset.current = null; }}
      onEndReached={() => { if (restore.current) layout(undefined, undefined, true); }}
      onEndReachedThreshold={0.1}
      onLayout={(event) => layout(event.nativeEvent.layout.height)}
      onContentSizeChange={(_, height) => layout(undefined, height)}
      scrollEventThrottle={80}
      initialNumToRender={40}
      maxToRenderPerBatch={INVERTED ? 40 : 200}
      ListEmptyComponent={isLoading ? <TmuxPaneLoading color={terminalColors.foreground} /> : (
        <Text style={[styles.message, { color: terminalColors.foreground }]}>
          {error || "(empty pane)"}
        </Text>
      )}
    />
  );

  return (
    <View style={[styles.container, { backgroundColor: terminalColors.background }]}>
      {onPage ? (
        <TmuxPiPager
          onPage={onPage}
          disabled={pagingBlocked(capture, pageDisabled)}
          selectMode={selectMode}
          edges={readEdges}
          resume={jumpToLatest}
          refetch={capture.refetch}
        >
          {output}
        </TmuxPiPager>
      ) : output}
      {(isLoadingMore || (error && content)) ? (
        <View style={styles.notice} pointerEvents="none">
          <Text numberOfLines={1} accessibilityLiveRegion="polite" style={styles.noticeText}>
            {isLoadingMore ? "Loading more history…" : "Showing last output · " + error}
          </Text>
        </View>
      ) : null}
      {reading && !selectMode && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Jump to latest output"
          testID="tmux-scroll-to-bottom"
          onPress={jumpToLatest}
          style={({ pressed }) => [styles.jump, pressed && { opacity: 0.75 }]}
        >
          {!error && reading.frame !== content && <Text style={styles.newOutput}>New output</Text>}
          <ArrowDownToLine size={18} color={theme.colors.background} />
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0, position: "relative" },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 12, paddingVertical: 10, flexGrow: 1, justifyContent: INVERTED ? "flex-end" : "flex-start" },
  contentText: { fontFamily: "monospace", fontSize: 13, lineHeight: 20, includeFontPadding: false },
  message: { fontSize: 14, textAlign: "center", padding: 24 },
  notice: {
    position: "absolute", top: 6, alignSelf: "center", maxWidth: "94%",
    backgroundColor: theme.colors.surface1, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12,
  },
  noticeText: { color: theme.colors.foreground, fontSize: 12 },
  jump: {
    position: "absolute", bottom: 12, right: 12, minWidth: 44, height: 44, borderRadius: 22,
    flexDirection: "row", paddingHorizontal: 12, gap: 6, alignItems: "center", justifyContent: "center",
    backgroundColor: theme.colors.foreground, elevation: 2,
  },
  newOutput: { color: theme.colors.background, fontSize: 13, fontWeight: "600" },
}));
