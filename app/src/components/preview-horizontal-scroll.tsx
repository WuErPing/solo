import { ScrollView, type ScrollViewProps } from "react-native";
import { PreviewGestureBoundary } from "./preview-gesture-boundary";

export function PreviewHorizontalScroll(props: ScrollViewProps) {
  return (
    <PreviewGestureBoundary>
      <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator {...props} />
    </PreviewGestureBoundary>
  );
}
