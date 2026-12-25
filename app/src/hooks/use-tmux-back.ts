import { useCallback } from "react";
import { BackHandler, Keyboard } from "react-native";
import { useFocusEffect } from "expo-router";
import { isNative } from "@/constants/platform";
import { useTmuxKeyBarStore } from "@/stores/tmux-keybar-store";

export function useTmuxBack(dismissOverlay?: () => void) {
  const expanded = useTmuxKeyBarStore((state) => state.expanded);
  const toggle = useTmuxKeyBarStore((state) => state.toggleExpanded);
  useFocusEffect(useCallback(() => {
    if (!isNative) return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else if (dismissOverlay) dismissOverlay();
      else if (expanded) toggle();
      else return false;
      return true;
    });
    return () => handler.remove();
  }, [dismissOverlay, expanded, toggle]));
}
