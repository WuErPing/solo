import { boundedScale } from "./preview-geometry";
import React, { useMemo, useState } from "react";
import { Alert, Platform, Pressable, ScrollView, Text, ToastAndroid, useWindowDimensions, View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { SvgXml } from "react-native-svg";
import * as Clipboard from "expo-clipboard";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSidebarAnimation } from "@/contexts/sidebar-animation-context";
import { useExplorerSidebarAnimationOptional } from "@/contexts/explorer-sidebar-animation-context";
import { Fonts } from "@/constants/theme";
import { DiagramLightbox } from "./diagram-lightbox";
import { useRenderedFigure } from "./preview-render";
import { PreviewBoundary } from "./preview-boundary";

interface MathTextProps {
  tex: string;
  display?: boolean;
  isDark?: boolean;
}

async function copyTex(tex: string) {
  try {
    const copied = await Clipboard.setStringAsync(tex);
    if (copied) {
      if (Platform.OS === "android" && Number(Platform.Version) < 33) {
        ToastAndroid.show("LaTeX copied", ToastAndroid.SHORT);
      }
      return;
    }
  } catch {
    // Show the TeX when the OS refuses clipboard access.
  }
  Alert.alert("Could not copy LaTeX", tex);
}

// Give horizontal drag priority over both workspace drawers only within a
// wide equation. The parent list still handles vertical scrolling.
function WideEquation({ children }: React.PropsWithChildren) {
  const left = useSidebarAnimation().openGestureRef;
  const right = useExplorerSidebarAnimationOptional()?.openGestureRef;
  const scroll = useMemo(() => {
    const gesture = Gesture.Native().blocksExternalGesture(left);
    if (right) gesture.blocksExternalGesture(right);
    return gesture;
  }, [left, right]);
  return (
    <GestureDetector gesture={scroll}>
      <ScrollView horizontal nestedScrollEnabled style={{ alignSelf: "stretch" }}>
        {children}
      </ScrollView>
    </GestureDetector>
  );
}

export const MathText = React.memo(function MathText({ tex, display = false }: MathTextProps) {
  const { theme } = useUnistyles();
  const { width, scale: density } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [available, setAvailable] = useState(0);
  const task = useMemo(() => tex.length <= 8192 ? { kind: "math" as const, tex, display } : null, [tex, display]);
  const data = useRenderedFigure(task);
  const color = theme.colors.foreground;
  const xml = useMemo(() => data?.xml?.replaceAll("currentColor", color), [data, color]);
  const fallback = <Text selectable style={{ fontFamily: Fonts.mono }}>{tex}</Text>;

  if (data === undefined) {
    return display ? <View style={{ height: 62 }} /> : <Text style={{ color: theme.colors.foregroundMuted }}>…</Text>;
  }
  if (!data || !xml) return fallback;

  const maxWidth = width - 2 * theme.spacing[4];
  const scale = boundedScale(data.widthPx, data.heightPx, density,
    display ? 1 : Math.min(1, Math.max(1, maxWidth) / data.widthPx));
  const size = { width: data.widthPx * scale, height: data.heightPx * scale };
  const formula = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"Expand formula " + tex}
      accessibilityHint="Long press to copy LaTeX"
      onPress={() => setExpanded(true)}
      onLongPress={() => void copyTex(tex)}
      style={size}
    >
      <SvgXml
        xml={xml}
        {...size}
        fallback={fallback}
        onError={() => {}}
        style={display ? undefined : { transform: [{ translateY: (data.baselineShiftPx ?? 0) * scale }] }}
      />
      {expanded ? (
        <DiagramLightbox formula xml={xml} widthPx={data.widthPx} heightPx={data.heightPx}
          onClose={() => setExpanded(false)} />
      ) : null}
    </Pressable>
  );

  return (
    <PreviewBoundary source={tex}>
      {display ? (
        <View style={{ marginVertical: 8, alignItems: "center" }}
          onLayout={event => setAvailable(event.nativeEvent.layout.width)}>
          {size.width > (available || maxWidth) ? (
            <WideEquation>{formula}</WideEquation>
          ) : formula}
        </View>
      ) : formula}
    </PreviewBoundary>
  );
});
