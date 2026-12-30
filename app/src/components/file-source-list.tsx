import { useCallback, useMemo, useRef } from "react";
import { FlatList, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { darkHighlightColors, lightHighlightColors } from "@getsolo/highlight";
import { CodeLine } from "./code-line";
import { lineNumberGutterWidth } from "./code-insets";
import { usePreviewScroll } from "./file-preview-scroll-view";
import { useWebScrollViewScrollbar } from "./use-web-scrollbar";
import { indexSourceBlocks, type SourceBlock } from "./source-preview";

interface Props {
  source: string;
  dark: boolean;
  pagerEnabled: boolean;
  desktopScrollbar: boolean;
}

export function FileSourceList({ source, dark, pagerEnabled, desktopScrollbar }: Props) {
  const ref = useRef<FlatList<SourceBlock>>(null);
  const scrollbar = useWebScrollViewScrollbar(ref, { enabled: desktopScrollbar });
  const { events, overlay } = usePreviewScroll(ref, scrollbar, pagerEnabled);
  const blocks = useMemo(() => indexSourceBlocks(source), [source]);
  const gutterWidth = lineNumberGutterWidth((blocks.at(-1)?.line ?? 0) + 16);
  const render = useCallback(({ item }: { item: SourceBlock }) => {
    const lines = source.slice(item.start, item.end).split(/\r?\n/);
    if (item.end !== source.length && lines.at(-1) === "") lines.pop();
    return (
      <View>
        {lines.map((text, index) => (
          <CodeLine
            key={item.line + index}
            tokens={[{ text, style: null }]}
            lineNumber={item.line + index}
            gutterWidth={gutterWidth}
            colorMap={dark ? darkHighlightColors : lightHighlightColors}
            baseColor={dark ? "#c9d1d9" : "#24292f"}
          />
        ))}
      </View>
    );
  }, [source, dark, gutterWidth]);
  return (
    <View style={styles.page}>
      <FlatList
        {...events}
        ref={ref}
        testID="file-source-list"
        data={blocks}
        keyExtractor={blockKey}
        renderItem={render}
        style={styles.page}
        contentContainerStyle={styles.content}
        windowSize={5}
        initialNumToRender={4}
        maxToRenderPerBatch={3}
        removeClippedSubviews={false}
        showsVerticalScrollIndicator={!desktopScrollbar}
      />
      {overlay}
    </View>
  );
}

function blockKey(block: SourceBlock) {
  return String(block.start);
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0 },
  content: { padding: theme.spacing[4] },
}));
