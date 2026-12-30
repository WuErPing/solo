import { useState, type ReactNode } from "react";
import { View, type ViewStyle } from "react-native";
import { isWeb } from "@/constants/platform";
import { useSafeAreaInsets } from "react-native-safe-area-context";

// Rotate just the reading surface. The activity, sidebar layout and other
// tabs keep their existing orientation. Never replace the child tree.
export function ReaderSurface({ full, landscape, children }: {
  full: boolean; landscape: boolean; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const [{ width, height }, measure] = useState({ width: 0, height: 0 });
  const rotated = landscape && height > width;
  const fill = full && isWeb
    ? { position: "fixed", top: 0, bottom: 0, left: 0, right: 0, zIndex: 10000 } as unknown as ViewStyle
    : { flex: 1, minHeight: 0 };
  return (
    <View style={[fill, full && !isWeb && { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={{ flex: 1, minHeight: 0 }} onLayout={event => measure(event.nativeEvent.layout)}>
        <View style={rotated ? {
          position: "absolute", width: height, height: width,
          left: (width - height) / 2, top: (height - width) / 2, transform: [{ rotate: "90deg" }],
        } : { flex: 1, minHeight: 0 }}>
          {children}
        </View>
      </View>
    </View>
  );
}
