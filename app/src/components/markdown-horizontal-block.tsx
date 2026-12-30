import type { ReactNode } from "react";
import { View } from "react-native";
import { isWeb } from "@/constants/platform";
import { PreviewHorizontalScroll } from "./preview-horizontal-scroll";

// Give columns enough room to wrap as text rather than one letter per line.
// Short tables and code blocks still fill the available width.
export function MarkdownHorizontalBlock({ children, columns = 0 }: {
  children: ReactNode;
  columns?: number;
}) {
  if (isWeb) return children;
  return (
    <PreviewHorizontalScroll style={{ alignSelf: "stretch" }} contentContainerStyle={{ flexGrow: 1 }}>
      <View style={{ width: columns ? columns * 112 : undefined, flexGrow: 1 }}>{children}</View>
    </PreviewHorizontalScroll>
  );
}
