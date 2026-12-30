import { PreviewGestureBoundary } from "./preview-gesture-boundary";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, View, useWindowDimensions } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { SvgXml } from "react-native-svg";
import { Maximize2 } from "lucide-react-native";
import { DiagramLightbox } from "./diagram-lightbox";
import { boundedScale, fitScale } from "./preview-geometry";
import { useRenderedFigure } from "./preview-render";
import { FigureSource, PreviewBoundary } from "./preview-boundary";
import { needsSvgRaster } from "./svg-document";
import type { RenderResult } from "./preview-render-queue";

interface Props {
  entry: RenderResult;
  source: string;
  testID?: string;
  label?: string;
}

// All native diagrams use the same margins, expansion action and zoom surface.
export function MarkdownFigure({ entry, source, testID, label = "Expand diagram" }: Props) {
  const { theme } = useUnistyles();
  const { width, scale: density } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [measured, setMeasured] = useState(0);
  const task = useMemo(() => {
    if (!entry.pngDataUrl && entry.xml && needsSvgRaster(entry.xml)) {
      return { kind: "raster" as const, svg: { ...entry, xml: entry.xml } };
    }
    return null;
  }, [entry]);
  const raster = useRenderedFigure(task);
  const figure = task ? raster : entry;
  const fallback = <FigureSource source={source} />;
  if (figure === undefined) return <ActivityIndicator style={{ height: 120 }} />;
  if (failed || !figure || (!figure.pngDataUrl && !figure.xml)) return fallback;
  const contentWidth = measured || Math.max(1, width - 2 * theme.spacing[4] - 2);
  const scale = boundedScale(figure.widthPx, figure.heightPx, density,
    Math.min(fitScale(figure.widthPx, contentWidth), 720 / figure.heightPx));
  const size = { width: figure.widthPx * scale, height: figure.heightPx * scale };

  return (
    <PreviewBoundary source={source}>
      <View style={styles.figure} testID={testID}>
        <PreviewGestureBoundary>
          <Pressable
            onLayout={event => setMeasured(event.nativeEvent.layout.width)}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={() => setExpanded(true)}
            style={styles.content}
          >
            {figure.pngDataUrl ? (
              <Image source={{ uri: figure.pngDataUrl }} style={size} resizeMode="contain" onError={() => setFailed(true)} />
            ) : (
              <SvgXml xml={figure.xml!} {...size} fallback={fallback} onError={() => {}} />
            )}
            <View style={[styles.badge, { backgroundColor: theme.colors.surface2 }]} pointerEvents="none">
              <Maximize2 size={12} color={theme.colors.foregroundMuted} />
            </View>
          </Pressable>
        </PreviewGestureBoundary>
        {expanded ? <DiagramLightbox {...figure} onClose={() => setExpanded(false)} /> : null}
      </View>
    </PreviewBoundary>
  );
}

const styles = StyleSheet.create(() => ({
  figure: {
    marginVertical: 8, borderRadius: 8, overflow: "hidden",
    borderWidth: 1, borderColor: "rgba(128,128,128,0.2)",
  },
  content: { alignItems: "center", paddingVertical: 16 },
  badge: { position: "absolute", top: 6, right: 6, width: 24, height: 24,
    borderRadius: 12, alignItems: "center", justifyContent: "center", opacity: 0.85 },
}));
