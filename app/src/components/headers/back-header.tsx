import { useCallback, type ReactNode } from "react";
import { Pressable } from "react-native";
import { useIsCompactFormFactor } from "@/constants/layout";
import { goBackOrReplace } from "@/utils/home-navigation";
import { useUnistyles } from "react-native-unistyles";
import { ArrowLeft } from "lucide-react-native";
import { headerIconSlotStyle } from "./header-icon-slot";
import { HomeButton } from "./home-button";
import { ScreenHeader } from "./screen-header";
import { ScreenTitle } from "./screen-title";

interface BackHeaderProps {
  title?: string;
  titleAccessory?: ReactNode;
  rightContent?: ReactNode;
  onBack?: () => void;
  borderless?: boolean;
}

export function BackHeader({
  title,
  titleAccessory,
  rightContent,
  onBack,
  borderless,
}: BackHeaderProps) {
  const { theme } = useUnistyles();
  const isCompact = useIsCompactFormFactor();
  const handleBack = useCallback(() => {
    if (onBack) {
      onBack();
      return;
    }
    goBackOrReplace();
  }, [onBack]);

  return (
    <ScreenHeader
      borderless={borderless}
      left={
        <>
          <Pressable
            onPress={handleBack}
            testID="header-back"
            style={({ pressed }) => [headerIconSlotStyle.slot, pressed && headerIconSlotStyle.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <ArrowLeft
              size={isCompact ? theme.iconSize.lg : theme.iconSize.md}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>
          {title && <ScreenTitle>{title}</ScreenTitle>}
          {titleAccessory}
        </>
      }
      right={
        <>
          {rightContent}
          <HomeButton />
        </>
      }
    />
  );
}
