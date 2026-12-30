import { useEffect, useState, type RefObject } from "react";
import { Image, Keyboard, Pressable, ScrollView, Text, TextInput, View, type ViewInstance } from "react-native";
import { ArrowDown, ArrowUp, Camera, Ellipsis, MessageSquarePlus, MoveHorizontal, RotateCw, Search, Terminal, X, ZoomIn, ZoomOut } from "lucide-react-native";
import { useUnistyles } from "react-native-unistyles";
import { persistAttachmentFromBase64 } from "@/attachments/service";
import { isWeb } from "@/constants/platform";
import type { PreviewDraft } from "@/stores/draft-quote";
import { capturePreview } from "./capture-preview";
import type { Commands, Outline, parseViewport, ReaderCommand } from "./reading-state";
import { Tool, styles } from "./preview-ui";

export type Panel = "find" | "zoom" | "more" | "console" | "agent" | null;
export type Viewport = NonNullable<ReturnType<typeof parseViewport>>;

interface Panels {
  panel: Panel;
  toggle: (panel: Panel) => void;
}

export function ReaderTools({ panel, toggle, action, zoom, disabled }: Panels & {
  action: (command: ReaderCommand) => void; zoom: number; disabled: boolean;
}) {
  return <>
    <Tool label="Fit to screen" icon={MoveHorizontal} disabled={disabled} onPress={() => action("fit")} />
    <Tool label="Zoom out" icon={ZoomOut} disabled={disabled} onPress={() => action("out")} />
    <Tool label="Zoom percentage" text={Math.round(zoom * 100) + "%"} disabled={disabled}
      selected={panel === "zoom"} onPress={() => toggle("zoom")} onLongPress={() => action("actual")} />
    <Tool label="Zoom in" icon={ZoomIn} disabled={disabled} onPress={() => action("in")} />
    <Tool label="Find on page" icon={Search} disabled={disabled} selected={panel === "find"} onPress={() => toggle("find")} />
    <Tool label="Console" icon={Terminal} selected={panel === "console"} onPress={() => toggle("console")} />
    <Tool label="Reader options" icon={Ellipsis} selected={panel === "more"} onPress={() => toggle("more")} />
  </>;
}

export function SearchBar({ commands, matches, close }: { commands: Commands; matches: string; close: () => void }) {
  const [query, setQuery] = useState("");
  const { theme } = useUnistyles();
  const move = (step: -1 | 1) => {
    // The Android keyboard can overlay the lower half of the WebView.
    if (!isWeb) Keyboard.dismiss();
    commands.current?.({ kind: "find", query, step });
  };
  useEffect(() => {
    const timer = setTimeout(() => commands.current?.({ kind: "find", query, step: 0 }), 140);
    return () => clearTimeout(timer);
  }, [commands, query]);
  useEffect(() => {
    const send = commands.current;
    return () => send?.({ kind: "find", query: "", step: 0 });
  }, [commands]);
  return (
    <View style={styles.bar}>
      <TextInput autoFocus value={query} onChangeText={setQuery} accessibilityLabel="Search text" maxLength={160}
        placeholder="Find on page" placeholderTextColor={theme.colors.foregroundMuted}
        style={styles.input} onSubmitEditing={() => move(1)} returnKeyType="search" />
      <Text accessibilityLiveRegion="polite" style={styles.label}>{query ? matches : ""}</Text>
      <Tool label="Previous match" icon={ArrowUp} disabled={!query} onPress={() => move(-1)} />
      <Tool label="Next match" icon={ArrowDown} disabled={!query} onPress={() => move(1)} />
      <Tool label="Close search" icon={X} onPress={close} />
    </View>
  );
}

export function ZoomChoices({ action, close }: {action: (command: ReaderCommand) => void; close: () => void}) {
  return <View style={styles.bar}>
    {[.5, .75, 1, 1.25, 1.5, 2, 3].map(value => (
      <Tool key={value} label={value === 1 ? "Actual size" : "Zoom to " + value * 100 + "%"}
        text={value === 1 ? "1:1" : value * 100 + "%"}
        onPress={() => { action(value === 1 ? "actual" : {kind:"scale", value}); close(); }} />
    ))}
  </View>;
}

export function ReaderOptions({ toggle, width, preset, rotate, rotated, canDraft, immersive, setImmersive }: Panels & {
  width: number; preset: (size: number) => void; rotate: () => void; rotated: boolean; canDraft: boolean;
  immersive: boolean; setImmersive: (next: boolean) => void;
}) {
  return <View style={styles.notice}>
    <View style={styles.options}>
      {([["Device",0],["Phone",390],["Tablet",768],["Desktop",1100]] as const).map(([label, value]) =>
        <Tool key={label} label={"Use " + label + " width"} text={label} selected={width === value}
          onPress={() => { preset(value); toggle(null); }} />)}
    </View>
    <View style={styles.options}>
      <Tool label="Landscape reader" text="Rotate" icon={RotateCw} selected={rotated} onPress={rotate} />
      <Tool label="Auto-hide toolbar" text="Auto hide" selected={immersive}
        onPress={() => setImmersive(!immersive)} />
      {canDraft ? <Tool label="Share with agent" text="Agent" icon={MessageSquarePlus} onPress={() => toggle("agent")} /> : null}
    </View>
  </View>;
}

export function MiniMap({ viewport: v, commands, outline }: { viewport: Viewport; commands: Commands; outline: Outline }) {
  if (v.width >= .995 && v.scale <= 1) return null;
  const width = 84, height = 60;
  const w = Math.max(5, v.width * width), h = Math.max(5, v.height * height);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Page overview" style={styles.overview}
      onPress={({ nativeEvent }) => {
        // RN Web dispatches a DOM click rather than a responder event.
        const point = nativeEvent as typeof nativeEvent & { offsetX?: number; offsetY?: number };
        commands.current?.({ kind:"jump", x:(point.offsetX ?? point.locationX) / width,
          y:(point.offsetY ?? point.locationY) / height });
      }}>
      {outline.map(([x,y,bw,bh], i) => <View key={i} pointerEvents="none" style={{
        position:"absolute", left:x*width, top:y*height, width:Math.max(1,bw*width-1),
        height:Math.max(1,bh*height-1), backgroundColor:"rgba(225,235,247,.22)",
      }} />)}
      <View pointerEvents="none" style={{position:"absolute", width:w, height:h,
        left:Math.max(0, Math.min(width - w, v.x * width)), top:Math.max(0, Math.min(height - h, v.y * height)),
        borderColor:"#82b7ff", borderWidth:1.5, backgroundColor:"rgba(91,163,255,0.42)", borderRadius:2}} />
    </Pressable>
  );
}

export function AgentPanel({ frame, onDraft, path, selection, errors, close }: {
  frame: RefObject<ViewInstance | null>; onDraft: PreviewDraft; path: string;
  selection: string; errors: string; close: () => void;
}) {
  const [image, setImage] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const capture = async () => {
    if (!frame.current) return;
    setBusy(true);
    setStatus("");
    try {
      const data = await capturePreview(frame.current);
      if (!data || data.length > 8_000_000) throw new Error("Capture too large");
      setImage(data);
    } catch {
      setStatus("Could not capture the preview. Check screen capture permissions.");
    } finally {
      setBusy(false);
    }
  };
  const attach = async () => {
    setBusy(true);
    try {
      const metadata = await persistAttachmentFromBase64({ base64: image, mimeType: "image/jpeg", fileName: "preview.jpg" });
      onDraft(path, "Preview screenshot", metadata);
      close();
    } catch {
      setStatus("Could not save screenshot.");
    } finally {
      setBusy(false);
    }
  };
  return <ScrollView style={styles.console}>
    <Text style={styles.label}>Add to the last chat or a new draft. Review before sending.</Text>
    {isWeb ? <Text style={styles.label}>For a screenshot, select the current Solo tab.</Text> : null}
    {selection ? <Text numberOfLines={2} style={styles.log}>{selection}</Text> : null}
    <View style={styles.options}>
      <Tool label="Quote selected text" text="Selection" disabled={!selection}
        onPress={() => { onDraft(path, selection); close(); }} />
      <Tool label="Quote console errors" text="Errors" disabled={!errors}
        onPress={() => { onDraft(path, errors); close(); }} />
      <Tool label="Take preview screenshot" text="Capture" icon={Camera} disabled={busy} onPress={capture} />
      <Tool label="Close sharing" icon={X} onPress={close} />
    </View>
    {image ? <>
      <Image source={{uri:"data:image/jpeg;base64," + image}} resizeMode="contain" style={{height:112,width:"100%"}} />
      <Tool label="Attach screenshot to draft" text="Attach screenshot" disabled={busy} onPress={attach} />
    </> : null}
    {status ? <Text style={styles.message}>{status}</Text> : null}
  </ScrollView>;
}
