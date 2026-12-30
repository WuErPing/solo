import type { StyleProp, ViewStyle } from "react-native";
import { PreviewHorizontalScroll } from "./preview-horizontal-scroll";

interface DiffScrollProps {
  children: React.ReactNode;
  scrollViewWidth: number;
  onScrollViewWidthChange: (width: number) => void;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

export function DiffScroll({
  children,
  scrollViewWidth: _scrollViewWidth,
  onScrollViewWidthChange,
  style,
  contentContainerStyle,
}: DiffScrollProps) {
  return (
    <PreviewHorizontalScroll
      bounces={false}
      style={style}
      contentContainerStyle={contentContainerStyle}
      onLayout={(e) => onScrollViewWidthChange(e.nativeEvent.layout.width)}
    >
      {children}
    </PreviewHorizontalScroll>
  );
}
