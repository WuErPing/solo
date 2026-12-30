import { useCallback, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Modal, ScrollView, Text, TextInput, View, type ViewInstance } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import { useUnistyles } from "react-native-unistyles";
import {
  ArrowLeft, ArrowRight, Code2, Maximize2, Minimize2, Monitor, RefreshCw, Smartphone,
  Square, Ellipsis, X,
} from "lucide-react-native";
import { parsePortTarget, type PageEvent } from "./page-document";
import { usePagePreview } from "@/hooks/use-page-preview";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { PreviewDraft } from "@/stores/draft-quote";
import { ReaderSurface } from "./reader-surface";
import { useReaderFullscreen } from "./reader-focus";
import { ReaderFrame } from "./reader-frame";
import { useReadingStorage } from "./reading-storage";
import { parseOutline, parseViewport, type Outline, type ReaderCommand } from "./reading-state";
import { AgentPanel, MiniMap, ReaderOptions, ReaderTools, SearchBar, ZoomChoices, type Panel } from "./reader-controls";
import { Tool, styles } from "./preview-ui";

interface Props {
  serverId: string;
  cwd: string;
  path: string;
  active: boolean;
  onDraft?: PreviewDraft;
  port?: number;
  source?: (path: string) => ReactNode;
}

function PreviewActions({ running, reload, stop, desktop, toggleDesktop, full, toggleFull }: {
  running: boolean;
  reload: () => void;
  stop: () => void;
  desktop: boolean;
  toggleDesktop: () => void;
  full: boolean;
  toggleFull?: () => void;
}) {
  return (
    <>
      {running ? (
        <Tool label={desktop ? "Mobile viewport" : "Desktop viewport"} icon={desktop ? Smartphone : Monitor}
          onPress={toggleDesktop} />
      ) : null}
      <Tool icon={RefreshCw} label="Reload preview" onPress={reload} />
      {running ? <Tool icon={Square} label="Stop preview" onPress={stop} /> : null}
      {toggleFull ? <Tool icon={full ? Minimize2 : Maximize2} label={full ? "Exit full screen" : "Full screen"} onPress={toggleFull} /> : null}
    </>
  );
}

interface Navigation {
  path: string;
  back: boolean;
  forward: boolean;
  go: (offset: number) => void;
  navigate: (path: string) => void;
}

export function HtmlPreview(props: Props) {
  const [history, setHistory] = useState({ paths: [props.path], index: 0 });
  const path = history.paths[history.index];
  const [scripts, setScripts] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [live, setLive] = useState(true);
  const [mode, setMode] = useState<"preview" | "source" | "stopped">("preview");
  const [preset, setPreset] = useState(0);
  const [rotated, rotate] = useState(false);
  const { full, toggle } = useReaderFullscreen(props.active);
  const { port } = props;
  const navigate = useCallback((next: string) => {
    if (port ? !/^\/(?!\/)/.test(next) : !/\.html?$/i.test(next)) return;
    setScripts(false);
    setHistory(last => {
      const paths = [...last.paths.slice(0, last.index + 1), next].slice(-64);
      return { paths, index: paths.length - 1 };
    });
  }, [port]);
  const go = (offset: number) => {
    setScripts(false);
    setMode("preview");
    setHistory(last => ({ ...last, index: last.index + offset }));
  };
  const reload = () => {
    setRefresh(count => count + 1);
    setMode("preview");
  };
  const navigation = { path, back: history.index > 0, forward: history.index + 1 < history.paths.length, go, navigate };
  const exit = () => { rotate(false); toggle(); };
  const toggleRotation = () => {
    if (!full && !port && !rotated) toggle();
    rotate(!rotated);
  };
  return (
    <ReaderSurface full={full} landscape={rotated && (full || !!port)}>
      <Reader key={JSON.stringify([props.serverId, props.cwd, port, path, scripts, refresh])}
        {...props} {...navigation} scripts={scripts} setScripts={setScripts}
        mode={mode} setMode={setMode} refresh={refresh} reload={reload} full={full}
        toggleFull={port ? undefined : exit} preset={preset} setPreset={setPreset}
        rotated={rotated} rotate={toggleRotation} live={live} setLive={setLive} />
    </ReaderSurface>
  );
}

interface ReaderProps extends Props, Navigation {
  scripts: boolean;
  setScripts: (value: boolean) => void;
  live: boolean;
  setLive: (value: boolean) => void;
  refresh: number;
  reload: () => void;
  full: boolean;
  toggleFull?: () => void;
  mode: "preview" | "source" | "stopped";
  setMode: (value: "preview" | "source" | "stopped") => void;
  preset: number;
  setPreset: (value: number) => void;
  rotated: boolean;
  rotate: () => void;
}

function useReaderState(props: ReaderProps) {
  const commands = useRef<((action: ReaderCommand) => void) | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [hidden, setHidden] = useState(false);
  const [immersive, setImmersive] = useState(true);
  const [entries, setEntries] = useState<string[]>([]);
  const [matches, setMatches] = useState("");
  const [selection, setSelection] = useState("");
  const [outline, setOutline] = useState<Outline>([]);
  const [viewport, setViewport] = useState({ scale: 1, width: 1, height: 1, x: 0, y: 0 });
  const [confirm, setConfirm] = useState(false);
  const receive = useStableEvent((event: PageEvent) => {
    switch (event.type) {
      case "link": props.navigate(event.text); break;
      case "viewport": {
        const view = parseViewport(event.text);
        if (view) setViewport(view);
        break;
      }
      case "hide": if (immersive && !panel && !confirm) setHidden(true); break;
      case "reveal": setHidden(false); break;
      case "selection": setSelection(event.text); break;
      case "outline": setOutline(parseOutline(event.text)); break;
      case "matches": setMatches(event.text.slice(0, 16)); break;
      default:
        setEntries(last => [...last.slice(-99), event.type === "error" ? "Error · " + event.text : event.text]);
    }
  });
  const action = (command: ReaderCommand) => {
    if (command === "actual") props.setPreset(0);
    commands.current?.(command);
  };
  const toggle = (value: Panel) => {
    setPanel(previous => previous === value ? null : value);
    setConfirm(false);
  };
  return { commands, panel, toggle, hidden, setHidden, immersive, setImmersive, entries, matches,
    selection, outline, viewport, receive, action, confirm, setConfirm };
}

type Controls = ReturnType<typeof useReaderState>;

function ReaderHeader({ props: p, controls: c, disabled }: {props: ReaderProps; controls: Controls; disabled: boolean}) {
  const { mode, port, path, scripts, live, preset, setPreset } = p;
  const toggleSource = () => {
    c.toggle(null);
    p.setMode(mode === "source" ? "preview" : "source");
  };
  return <>
    <View style={styles.bar}>
      <Tool icon={ArrowLeft} label="Previous page" disabled={!p.back} onPress={() => p.go(-1)} />
      <Tool icon={ArrowRight} label="Next page" disabled={!p.forward} onPress={() => p.go(1)} />
      <Text style={styles.address} numberOfLines={1} ellipsizeMode="middle">{port ? `localhost:${port}` : ""}{path}</Text>
      <PreviewActions running={mode === "preview"} reload={p.reload} stop={() => { c.toggle(null); p.setMode("stopped"); }}
        desktop={!!preset} toggleDesktop={() => setPreset(preset ? 0 : 1100)} full={p.full} toggleFull={p.toggleFull} />
    </View>
    <View style={styles.bar}>
      {p.source ? <Tool label={mode === "source" ? "Show preview" : "Show source"}
        icon={Code2} text={mode === "source" ? "Preview" : undefined} onPress={toggleSource} /> : null}
      {mode === "preview" ? <>
        <Tool label="Auto refresh" text={live ? "Live" : "Paused"} selected={live} onPress={() => p.setLive(!live)} />
        <Tool label={scripts ? "Disable JavaScript" : "Enable JavaScript"} text={scripts ? "JS on" : "JS off"}
          selected={scripts} onPress={() => scripts ? p.setScripts(false) : c.setConfirm(!c.confirm)} />
        <View style={styles.spacer} />
        <ReaderTools panel={c.panel} toggle={c.toggle} action={c.action} zoom={c.viewport.scale} disabled={disabled} />
      </> : null}
    </View>
    {c.confirm && mode === "preview" ? (
      <View style={styles.notice}>
        <Text style={styles.label}>Run JavaScript for this page and live updates? Scripts may navigate the frame to external sites. Only allow projects you trust.</Text>
        <View style={styles.bar}>
          <Tool label="Cancel" text="Cancel" onPress={() => c.setConfirm(false)} />
          <Tool label="Run scripts" text="Run scripts" selected onPress={() => p.setScripts(true)} />
        </View>
      </View>
    ) : null}
  </>;
}

function ReaderPanel({ props: p, controls: c, frame, warnings }: {
  props: ReaderProps; controls: Controls; frame: React.RefObject<ViewInstance | null>; warnings?: string[];
}) {
  const close = () => c.toggle(null);
  switch (c.panel) {
    case "find": return <SearchBar commands={c.commands} matches={c.matches} close={close} />;
    case "zoom": return <ZoomChoices action={c.action} close={close} />;
    case "more": return <ReaderOptions panel={c.panel} toggle={c.toggle} preset={p.setPreset} width={p.preset}
      rotate={() => { p.rotate(); close(); }} rotated={p.rotated} canDraft={!!p.onDraft}
      immersive={c.immersive} setImmersive={c.setImmersive} />;
    case "console": return <ScrollView style={styles.console} testID="preview-console">
      <Text selectable style={styles.log}>{[...(warnings ?? []), ...c.entries].join("\n") || "No console messages"}</Text>
    </ScrollView>;
    case "agent": return p.onDraft ? <AgentPanel onDraft={p.onDraft} frame={frame} close={close}
      path={p.port ? `http://localhost:${p.port}${p.path}` : p.path} selection={c.selection}
      errors={c.entries.filter(e => e.startsWith("Error · ")).slice(-8).join("\n").slice(-4096)} /> : null;
    default: return null;
  }
}

function Reader(props: ReaderProps) {
  const { active, mode, serverId, cwd, port, path, scripts, live, refresh } = props;
  const result = usePagePreview({ serverId, cwd, port, path, scripts }, active && mode === "preview", live, refresh);
  return <ReaderContent key={result.snapshot?.frameId} props={props} result={result} />;
}

function ReaderContent({ props, result }: { props: ReaderProps; result: ReturnType<typeof usePagePreview> }) {
  const { active, mode, serverId, cwd, port, path, scripts, preset } = props;
  const c = useReaderState(props);
  const [width, setWidth] = useState(0);
  const frame = useRef<ViewInstance>(null);
  const ready = useReadingStorage();
  const { snapshot, error } = result;
  const scale = preset && width ? width / preset : 1;
  return (
    <View style={styles.page} testID="html-preview" onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {c.hidden ? <View style={styles.reveal}>
        <Tool label="Show controls" icon={Ellipsis} onPress={() => c.setHidden(false)} />
      </View> : <ReaderHeader props={props} controls={c} disabled={!snapshot} />}
      <ReaderPanel props={props} controls={c} frame={frame} warnings={snapshot?.warnings} />
      {mode === "source" ? props.source?.(path) : mode === "stopped" ? (
        <View style={styles.center}><Text style={styles.label}>Preview stopped</Text>
          <Tool text="Reload" label="Reload" onPress={props.reload} /></View>
      ) : active ? <>
        {error ? <Text style={styles.message} numberOfLines={2}>{snapshot ? "Showing saved preview. " : ""}{error}</Text> : null}
        <View style={styles.frame}>
          <View style={styles.frame} ref={frame} collapsable={false}>
            {ready && snapshot && (!preset || width > 0) ? <ReaderFrame key={snapshot.frameId} html={snapshot.html} sheets={snapshot.sheets}
              readingKey={(port ? "temporary:" : "") + JSON.stringify([serverId,cwd,port,path])} scripts={scripts} scale={scale}
              commands={c.commands} onEvent={c.receive} /> : <ActivityIndicator />}
          </View>
          {snapshot ? <MiniMap commands={c.commands} viewport={c.viewport} outline={c.outline} /> : null}
        </View>
      </> : null}
    </View>
  );
}

export function DevPreview({ serverId, cwd, onDraft, onClose }: { serverId: string; cwd: string; onDraft?: PreviewDraft; onClose: () => void }) {
  const [input, setInput] = useState("");
  const [error, setError] = useState(false);
  const [target, setTarget] = useState<ReturnType<typeof parsePortTarget>>(null);
  const open = () => {
    const next = parsePortTarget(input);
    setError(!next);
    if (next) setTarget(next);
  };
  const { theme } = useUnistyles();
  return (
    <Modal visible onRequestClose={onClose}>
      <GestureHandlerRootView style={styles.page}>
        <SafeAreaView style={styles.page}>
          <View style={styles.bar}>
            <Tool label="Close browser" icon={X} onPress={onClose} />
            <TextInput
              style={styles.input} value={input} onChangeText={setInput} autoCapitalize="none" autoCorrect={false}
              placeholder="5173 or localhost address" placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="Development port" returnKeyType="go" onSubmitEditing={open}
            />
            <Tool label="Open port" text="Open" selected onPress={open} />
          </View>
          {error ? <Text style={styles.message}>Enter a development port, such as 5173 or http://localhost:3000/.</Text> : null}
          {target ? (
            <HtmlPreview key={JSON.stringify(target)} serverId={serverId} cwd={cwd} {...target} active
              onDraft={onDraft ? (...args) => { onClose(); onDraft(...args); } : undefined} />
          ) : (
            <View style={styles.center}>
              <Text style={styles.title}>Preview a local server</Text>
              <Text style={styles.label}>Open a running HTTP service on this Solo host. Preview uses read-only GET requests.</Text>
            </View>
          )}
        </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  );
}
