import { findNodeHandle, Platform, type ViewInstance } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

type FocusModule = { focus(tag: number): Promise<boolean> };
const nativeFocus = Platform.OS === "android"
  ? requireOptionalNativeModule<FocusModule>("SoloTerminalFocus")
  : null;

export async function requestTerminalFocus(container: ViewInstance | null) {
  if (!nativeFocus || !container) return;
  const tag = findNodeHandle(container);
  if (tag != null) await nativeFocus.focus(tag);
}
