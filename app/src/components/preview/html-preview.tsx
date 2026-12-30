import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { getRandomBytes } from "expo-crypto";
import {
  ArrowLeft, ArrowRight, Code2, MoveHorizontal, Maximize2, Minimize2, Monitor, RefreshCw, Smartphone,
  Square, Terminal, X, ZoomIn, ZoomOut, type LucideIcon,
} from "lucide-react-native";
import { buildPageDocument, parsePageEvent, parsePortTarget } from "./page-document";
import { ReadingHistory, parseReading, type ZoomAction } from "./reading-state";
import { PageFrame } from "./page-frame";
import { usePagePreview } from "@/hooks/use-page-preview";

interface Props {
  serverId: string;
  cwd: string;
  path: string;
  active: boolean;
  port?: number;
  source?: (path: string) => ReactNode;
}

function Tool({ label, icon: Icon, disabled, selected, onPress, text }: {
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  selected?: boolean;
  onPress: () => void;
  text?: string;
}) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.tool, (selected || pressed) && styles.selected, disabled && styles.disabled]}
    >
      {Icon ? <Icon size={16} color={theme.colors.foreground} /> : null}
      {text ? <Text style={styles.label}>{text}</Text> : null}
    </Pressable>
  );
}

const readings = new ReadingHistory();

interface ReaderProps {
  readingKey: string;
  commands: React.RefObject<((action: ZoomAction) => void) | null>;
}

interface PageProps extends ReaderProps {
  page: ReturnType<typeof usePagePreview>;
  scripts: boolean;
  scale: number;
  showConsole: boolean;
  navigate: (path: string) => void;
}

function Snapshot({ html, scripts, scale, navigate, showConsole, warnings, readingKey, commands }: ReaderProps & {
  html: string;
  scripts: boolean;
  scale: number;
  navigate: (path: string) => void;
  showConsole: boolean;
  warnings?: string[];
}) {
  const [channel] = useState(() => Array.from(getRandomBytes(16), (n) => n.toString(16).padStart(2, "0")).join(""));
  // Never rebuild the frame in response to scrolling or zooming.
  const [initial] = useState(() => readings.read(readingKey));
  const document = useMemo(() => buildPageDocument(html, scripts, channel, initial), [channel, html, scripts, initial]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [entries, setEntries] = useState<string[]>([]);
  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => setStatus("failed"), 15000);
    return () => clearTimeout(timer);
  }, [status]);
  const receive = useCallback((raw: unknown) => {
    const event = parsePageEvent(raw, channel);
    if (!event) return;
    switch (event.type) {
      case "ready": setStatus("ready"); break;
      case "link": navigate(event.text); break;
      case "reading": {
        const reading = parseReading(event.text);
        if (reading) readings.save(readingKey, reading);
        break;
      }
      default:
        setEntries((last) => [...last.slice(-99), event.type === "error" ? "Error · " + event.text : event.text]);
    }
  }, [channel, navigate, readingKey]);

  return (
    <>
      <View style={styles.frame}>
        {status === "failed" ? (
          <Text style={styles.message}>Preview stopped responding. Reload the page or disable scripts.</Text>
        ) : (
          <PageFrame commands={commands} document={document} scale={scale} onEvent={receive} onFailure={() => setStatus("failed")} />
        )}
      </View>
      {showConsole ? (
        <ScrollView style={styles.console} testID="preview-console">
          <Text selectable style={styles.log}>
            {[...(warnings ?? []), ...entries].join("\n") || "No console messages"}
          </Text>
        </ScrollView>
      ) : null}
    </>
  );
}

function Page({ page, scripts, scale, navigate, showConsole, commands, readingKey }: PageProps) {
  const { snapshot, error } = page;
  return (
    <>
      {error ? <Text style={styles.message} selectable>{error}</Text> : null}
      {snapshot ? (
        <Snapshot key={snapshot.revision} {...snapshot} scripts={scripts} scale={scale}
          commands={commands} readingKey={readingKey} navigate={navigate} showConsole={showConsole} />
      ) : !error ? (
        <View style={styles.center}><ActivityIndicator /><Text style={styles.label}>Loading preview…</Text></View>
      ) : null}
    </>
  );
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

export function HtmlPreview({ serverId, cwd, path: initialPath, port, source, active }: Props) {
  const [history, setHistory] = useState({ paths: [initialPath], index: 0 });
  const path = history.paths[history.index];
  const [mode, setMode] = useState<"preview" | "source" | "stopped">("preview");
  const [refresh, setRefresh] = useState(0);
  const [scripts, setScripts] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [live, setLive] = useState(true);
  const [showConsole, setShowConsole] = useState(false);
  const [full, setFull] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const commands = useRef<((action: ZoomAction) => void) | null>(null);
  const readingKey = JSON.stringify([serverId, cwd, port, path]);
  const [width, setWidth] = useState(0);
  const navigate = useCallback((next: string) => {
    if (port ? !/^\/(?!\/)/.test(next) : !/\.html?$/i.test(next)) return;
    setScripts(false);
    setConfirm(false);
    setHistory((last) => {
      const paths = [...last.paths.slice(0, last.index + 1), next].slice(-64);
      return { paths, index: paths.length - 1 };
    });
  }, [port]);
  const reload = () => {
    setRefresh((count) => count + 1);
    setMode("preview");
  };
  const go = (offset: number) => {
    setScripts(false);
    setConfirm(false);
    setHistory((last) => ({ ...last, index: last.index + offset }));
    setMode("preview");
  };
  const scale = desktop && width ? width / 1100 : 1;
  const page = usePagePreview({ serverId, cwd, path, port, scripts }, active && mode === "preview", live, refresh);
  const zoom = (action: ZoomAction) => {
    if (action === "actual") setDesktop(false);
    commands.current?.(action);
  };
  const content = (
    <View style={styles.page} testID="html-preview" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={styles.bar}>
        <Tool icon={ArrowLeft} label="Previous page" disabled={history.index === 0} onPress={() => go(-1)} />
        <Tool icon={ArrowRight} label="Next page" disabled={history.index + 1 === history.paths.length} onPress={() => go(1)} />
        <Text style={styles.address} numberOfLines={1} ellipsizeMode="middle">{port ? `localhost:${port}` : ""}{path}</Text>
        <PreviewActions running={mode === "preview"} reload={reload} stop={() => setMode("stopped")}
          desktop={desktop} toggleDesktop={() => setDesktop(!desktop)}
          full={full} toggleFull={port ? undefined : () => setFull(!full)} />
      </View>
      <View style={styles.bar}>
        {source ? (
          <Tool label={mode === "source" ? "Show preview" : "Show source"} icon={Code2}
            text={mode === "source" ? "Preview" : "Source"} onPress={() => setMode(mode === "source" ? "preview" : "source")} />
        ) : null}
        {mode !== "source" ? (
          <>
            <Tool label="Auto refresh" text={live ? "Live" : "Paused"} selected={live} onPress={() => setLive(!live)} />
            <Tool label={scripts ? "Disable JavaScript" : "Enable JavaScript"} text={scripts ? "JS on" : "JS off"}
              selected={scripts} onPress={() => scripts ? setScripts(false) : setConfirm(!confirm)} />
            <View style={styles.spacer} />
            <Tool label="Fit to screen" icon={MoveHorizontal} disabled={!page.snapshot} onPress={() => zoom("fit")} />
            <Tool label="Actual size" text="1:1" disabled={!page.snapshot} onPress={() => zoom("actual")} />
            <Tool label="Zoom out" icon={ZoomOut} disabled={!page.snapshot} onPress={() => zoom("out")} />
            <Tool label="Zoom in" icon={ZoomIn} disabled={!page.snapshot} onPress={() => zoom("in")} />
            <Tool label="Console" icon={Terminal} selected={showConsole} onPress={() => setShowConsole(!showConsole)} />
          </>
        ) : null}
      </View>
      {confirm && mode !== "source" ? (
        <View style={styles.notice}>
          <Text style={styles.label}>Run JavaScript for this page and live updates? Scripts may navigate the frame to external sites. Only allow projects you trust.</Text>
          <View style={styles.bar}>
            <Tool label="Cancel" text="Cancel" onPress={() => setConfirm(false)} />
            <Tool label="Run scripts" text="Run scripts" selected onPress={() => { setConfirm(false); setScripts(true); }} />
          </View>
        </View>
      ) : null}
      {mode === "source" ? source?.(path) : mode === "stopped" ? (
        <View style={styles.center}><Text style={styles.label}>Preview stopped</Text><Tool text="Reload" label="Reload" onPress={reload} /></View>
      ) : active ? (
        <Page key={JSON.stringify([readingKey, scripts, refresh])} page={page} scripts={scripts}
          commands={commands} readingKey={readingKey} scale={scale} showConsole={showConsole} navigate={navigate} />
      ) : null}
    </View>
  );
  return full ? (
    <Modal visible={active} onRequestClose={() => setFull(false)}>
      <GestureHandlerRootView style={styles.page}>
        <SafeAreaView style={styles.page}>{content}</SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  ) : content;
}

export function DevPreview({ serverId, cwd, onClose }: { serverId: string; cwd: string; onClose: () => void }) {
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
            <HtmlPreview key={JSON.stringify(target)} serverId={serverId} cwd={cwd} {...target} active />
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

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  frame: { flex: 1, minHeight: 0, overflow: "hidden", backgroundColor: "#fff" },
  bar: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", minHeight: 42,
    paddingHorizontal: 4, paddingVertical: 3, borderBottomWidth: 1, borderColor: theme.colors.border,
  },
  tool: {
    minWidth: 34, minHeight: 36, paddingHorizontal: 7, borderRadius: 7,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4,
  },
  input: { flex: 1, minWidth: 100, paddingHorizontal: 10, color: theme.colors.foreground, fontSize: 15 },
  selected: { backgroundColor: theme.colors.surface2 },
  disabled: { opacity: 0.35 },
  label: { fontSize: 13, color: theme.colors.foreground },
  title: { fontSize: 18, fontWeight: "600", color: theme.colors.foreground },
  address: { flex: 1, fontSize: 13, color: theme.colors.foregroundMuted, marginHorizontal: 5 },
  spacer: { flexGrow: 1 },
  notice: { backgroundColor: theme.colors.surface1, padding: 10 },
  message: { padding: 12, color: theme.colors.destructive, backgroundColor: theme.colors.surface1 },
  console: { maxHeight: "35%", padding: 10, backgroundColor: theme.colors.surface1 },
  log: { fontSize: 12, lineHeight: 18, color: theme.colors.foreground },
  center: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24, gap: 12 },
}));
