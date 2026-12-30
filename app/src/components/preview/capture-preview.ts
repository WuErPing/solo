import type { ViewInstance } from "react-native";
import { captureRef } from "react-native-view-shot";

// Capture only the preview frame, never surrounding chats or app chrome.
export function capturePreview(view: ViewInstance) {
  return captureRef(view, { format: "jpg", quality: 0.88, result: "base64" });
}
