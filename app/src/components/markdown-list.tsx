import { useCallback, useRef, type ReactElement } from "react";
import { FlatList, View, type ListRenderItemInfo } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { usePreviewScroll } from "./file-preview-scroll-view";
import { useWebScrollViewScrollbar } from "./use-web-scrollbar";

interface Props {
  blocks: string[];
  offset?: number;
  onPosition?: (y: number) => void;
  renderBlock: (text: string, index: number) => ReactElement;
  pagerEnabled: boolean;
  desktopScrollbar: boolean;
}

function blockKey(item: string, index: number) {
  return index + ":" + item.slice(0, 32);
}

// Virtualization bounds native SVG trees as well as work sent to the renderer.
// Keep the service outside of cells so recycling cannot reset the queue.
export function MarkdownList({ blocks, renderBlock, pagerEnabled, desktopScrollbar, offset = 0, onPosition }: Props) {
  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<string>) => renderBlock(item, index),
    [renderBlock],
  );
  const ref = useRef<FlatList<string>>(null);
  const restore = useRef(offset);
  const scrollbar = useWebScrollViewScrollbar(ref, { enabled: desktopScrollbar });
  const { events, overlay } = usePreviewScroll(ref, scrollbar, pagerEnabled);
  return (
    <View style={styles.page}>
      <FlatList
        {...events}
        onScrollBeginDrag={() => { restore.current = 0; }}
        onScroll={event => {
          events.onScroll(event);
          if (!restore.current) onPosition?.(Math.max(0, event.nativeEvent.contentOffset.y));
        }}
        onContentSizeChange={(width,height) => {
          events.onContentSizeChange(width,height);
          if (restore.current && height >= restore.current) {
            ref.current?.scrollToOffset({ offset: restore.current, animated: false });
            restore.current = 0;
          }
        }}
        ref={ref}
        style={styles.page}
        contentContainerStyle={styles.content}
        data={blocks}
        renderItem={renderItem}
        keyExtractor={blockKey}
        initialNumToRender={3}
        windowSize={3}
        maxToRenderPerBatch={2}
        updateCellsBatchingPeriod={32}
        removeClippedSubviews={false}
        showsVerticalScrollIndicator={!desktopScrollbar}
      />
      {overlay}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0 },
  content: { padding: theme.spacing[4] },
}));
