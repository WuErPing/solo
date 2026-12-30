import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { Maximize2, Minimize2, RotateCw, Search, X, ZoomIn, ZoomOut } from "lucide-react-native";
import { Tool, styles } from "./preview-ui";

interface Props {
  full: boolean;
  toggle: () => void;
  rotate: () => void;
  rotated: boolean;
  zoom: number;
  adjust: (value: number) => void;
  search?: (query: string) => void;
  matches?: number;
}

// Shared controls for native Markdown and the sandboxed graphic reader.
export function DocumentTools({ full, toggle, rotate, rotated, zoom, adjust, search, matches }: Props) {
  const [finding, setFinding] = useState(false);
  return <>
    <View style={styles.bar}>
      <Tool label="Zoom out" icon={ZoomOut} disabled={zoom <= .75} onPress={() => adjust(zoom - .25)} />
      <Tool label="Actual size" text={Math.round(zoom * 100) + "%"} onPress={() => adjust(1)} />
      <Tool label="Zoom in" icon={ZoomIn} disabled={zoom >= 2} onPress={() => adjust(zoom + .25)} />
      <View style={styles.spacer} />
      {search ? <Tool label="Find in document" icon={Search} selected={finding}
        onPress={() => { search(""); setFinding(!finding); }} /> : null}
      <Tool label="Landscape reader" icon={RotateCw} selected={rotated} onPress={rotate} />
      <Tool label={full ? "Exit full screen" : "Full screen"} icon={full ? Minimize2 : Maximize2} onPress={toggle} />
    </View>
    {finding ? <View style={styles.bar}>
      <TextInput accessibilityLabel="Filter passages" autoFocus maxLength={140} onChangeText={search}
        style={styles.input} placeholder="Filter passages" />
      <Text style={styles.label}>{matches} passages</Text>
      <Tool icon={X} label="Close search" onPress={() => { setFinding(false); search?.(""); }} />
    </View> : null}
  </>;
}

export function scaleText<T extends object>(styles: T, zoom: number): T {
  if (zoom === 1) return styles;
  return Object.fromEntries(Object.entries(styles).map(([key, style]) => {
    const next = { ...style };
    if (typeof next.fontSize === "number") next.fontSize *= zoom;
    if (typeof next.lineHeight === "number") next.lineHeight *= zoom;
    return [key, next];
  })) as T;
}
