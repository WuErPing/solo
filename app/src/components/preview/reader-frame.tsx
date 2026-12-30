import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { getRandomBytes } from "expo-crypto";
import { useUnistyles } from "react-native-unistyles";
import { buildPageDocument, parsePageEvent, type PageEvent } from "./page-document";
import { PageFrame } from "./page-frame";
import { parseReading, type Commands } from "./reading-state";
import { readPosition, saveReading } from "./reading-storage";
import { retryDelay } from "./reader-policy";

interface Props {
  html: string;
  sheets?: string[];
  scripts: boolean;
  readingKey: string;
  scale: number;
  commands: Commands;
  onEvent: (event: PageEvent) => void;
}

function Browser({ html, scripts, sheets, readingKey, commands, scale, onEvent, onCrash, onPatchFailure }:
  Props & { onCrash: () => void; onPatchFailure: () => void }) {
  // Freeze srcDoc for the lifetime of this renderer. Only a new document,
  // explicit reload or failed patch should replace the browsing context.
  const [initial] = useState(() => ({
    html, position: readPosition(readingKey),
    channel: Array.from(getRandomBytes(16), n => n.toString(16).padStart(2, "0")).join(""),
  }));
  const source = useMemo(() => buildPageDocument(initial.html, scripts, initial.channel, initial.position), [initial, scripts]);
  const [ready, setReady] = useState(false);
  const last = useRef(initial.html);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(onCrash, 15000);
    return () => clearTimeout(timer);
  }, [ready, onCrash]);
  useEffect(() => {
    if (!ready || html === last.current) return;
    if (!sheets || !commands.current) return onPatchFailure();
    last.current = html;
    commands.current({ kind: "styles", sheets });
  }, [ready, html, sheets, commands, onPatchFailure]);
  const receive = useCallback((raw: unknown) => {
    const event = parsePageEvent(raw, initial.channel);
    if (!event) return;
    if (event.type === "ready") setReady(true);
    else if (event.type === "style-failed") onPatchFailure();
    else if (event.type === "reading") {
      const state = parseReading(event.text);
      if (state) saveReading(readingKey, state);
    } else onEvent(event);
  }, [initial.channel, readingKey, onEvent, onPatchFailure]);
  return <PageFrame channel={initial.channel} document={source} scale={scale} commands={commands} onEvent={receive} onFailure={onCrash} />;
}

export const ReaderFrame = memo(function ReaderFrame(props: Props) {
  const { theme } = useUnistyles();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [generation, setGeneration] = useState(0);
  const crash = useCallback(() => setFailed(true), []);
  const rebuild = useCallback(() => setGeneration(n => n + 1), []);
  const delay = retryDelay(attempt);
  useEffect(() => {
    if (!failed || delay == null) return;
    const timer = setTimeout(() => {
      setAttempt(n => n + 1);
      setFailed(false);
    }, delay);
    return () => clearTimeout(timer);
  }, [failed, delay]);
  if (!failed) return <Browser key={generation} {...props} onCrash={crash} onPatchFailure={rebuild} />;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, backgroundColor: theme.colors.surface0 }}>
      {delay != null ? <ActivityIndicator /> : null}
      <Text style={{ color: theme.colors.foreground }}>
        {delay != null ? "Restoring preview…" : "Preview stopped. Retry or disable scripts."}
      </Text>
      {delay == null ? (
        <Pressable accessibilityRole="button" onPress={() => { setAttempt(0); setFailed(false); }}>
          <Text style={{ color: theme.colors.foreground, padding: 12 }}>Retry preview</Text>
        </Pressable>
      ) : null}
    </View>
  );
});
