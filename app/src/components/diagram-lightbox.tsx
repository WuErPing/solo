// Shared by SVG, Mermaid, PlantUML and math. Zoom the bounded drawing
// surface as a whole to keep gestures independent of the input format.
import { boundedScale } from "./preview-geometry";
import { useMemo, useState } from "react";
import { ActivityIndicator, Image, Modal, PixelRatio, Pressable, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SvgXml } from "react-native-svg";
import { ReaderSurface } from "./preview/reader-surface";
import { RotateCw, X } from "lucide-react-native";
import { MermaidZoomView } from "./mermaid-zoom-view";

interface DiagramLightboxProps {
  xml?: string;
  /** Raster data from the inline preview; preferred to keep colors identical. */
  pngDataUrl?: string;
  /** Natural (unscaled) diagram size in CSS px. */
  widthPx: number;
  heightPx: number;
  formula?: boolean;
  onClose: () => void;
}

export function DiagramLightbox({
  xml,
  pngDataUrl,
  widthPx,
  heightPx,
  formula,
  onClose,
}: DiagramLightboxProps) {
  const { theme } = useUnistyles();
  const [landscape, setLandscape] = useState(false);
  const insets = useSafeAreaInsets();
  const scale = boundedScale(widthPx, heightPx, PixelRatio.get(), formula ? 8 : xml && !pngDataUrl ? 3 : 1);
  const width = widthPx * scale;
  const height = heightPx * scale;
  const inset = formula ? Math.min(width * 0.06, height * 0.3) : 0;
  const surface = { width: width + 2 * inset, height: height + 2 * inset, padding: inset };

  const closeButtonStyle = useMemo(
    () => [
      styles.closeButton,
      {
        top: insets.top + theme.spacing[3],
        right: insets.right + theme.spacing[3],
      },
    ],
    [insets.top, insets.right, theme.spacing],
  );

  return (
    <Modal transparent animationType="fade" statusBarTranslucent visible onRequestClose={onClose}>
      <ReaderSurface full={false} landscape={landscape}>
      <View style={styles.root}>
        <View style={styles.backdrop} />
        {xml || pngDataUrl ? (
          <MermaidZoomView landscape={landscape} contentWidth={surface.width} contentHeight={surface.height}>
            {/* Diagrams are rendered for the app theme with a transparent
                background, so the card reproduces the inline preview's surface;
                without it dark-on-transparent text vanishes into the backdrop. */}
            <View
              testID="diagram-lightbox-surface"
              style={[styles.content, surface, { backgroundColor: theme.colors.background }]}
            >
              {pngDataUrl ? (
                <Image
                  testID="diagram-lightbox-image"
                  source={{ uri: pngDataUrl }}
                  style={{ width, height }}
                  resizeMode="contain"
                />
              ) : (
                <SvgXml xml={xml!} width={width} height={height} />
              )}
            </View>
          </MermaidZoomView>
        ) : (
          <View style={styles.loading}>
            <ActivityIndicator size="large" color={theme.colors.foregroundMuted} />
          </View>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Rotate diagram"
          onPress={() => setLandscape(!landscape)}
          style={[...closeButtonStyle, { right: insets.right + theme.spacing[3] + 44 }]}
        >
          <RotateCw size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
        <Pressable
          testID="diagram-lightbox-close"
          accessibilityRole="button"
          accessibilityLabel="Close diagram"
          hitSlop={8}
          onPress={onClose}
          style={closeButtonStyle}
        >
          <X size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      </ReaderSurface>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.92)",
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    overflow: "hidden",
  },
  closeButton: {
    position: "absolute",
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
  },
}));
