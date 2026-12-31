import { Image, type ImageStyle } from "react-native";

interface SoloLogoProps {
  size?: number;
  fadeDuration?: number;
}

export function SoloLogo({ size = 64, fadeDuration }: SoloLogoProps) {
  const style: ImageStyle = {
    width: size,
    height: size,
    resizeMode: "contain",
  };

  return (
    <Image
      source={require("../../../assets/images/solo-logo.png")}
      style={style}
      fadeDuration={fadeDuration}
    />
  );
}
