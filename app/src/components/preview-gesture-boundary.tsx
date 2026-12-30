import { useMemo, type ReactElement } from "react";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSidebarAnimationOptional } from "@/contexts/sidebar-animation-context";
import { useExplorerSidebarAnimationOptional } from "@/contexts/explorer-sidebar-animation-context";

// Only touches starting on this native child compete with the drawers.
// Reaching a scroll limit must never hand the current drag to a drawer.
export function PreviewGestureBoundary({ children }: { children: ReactElement }) {
  const left = useSidebarAnimationOptional()?.openGestureRef;
  const explorer = useExplorerSidebarAnimationOptional();
  const right = explorer?.openGestureRef;
  const close = explorer?.closeGestureRef;
  const gesture = useMemo(() => {
    const native = Gesture.Native().shouldCancelWhenOutside(false);
    if (left) native.blocksExternalGesture(left);
    if (right) native.blocksExternalGesture(right);
    if (close) native.blocksExternalGesture(close);
    return native;
  }, [left, right, close]);

  return <GestureDetector gesture={gesture}>{children}</GestureDetector>;
}
