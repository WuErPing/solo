import React, { memo, useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Fonts } from "@/constants/theme";
import { useSessionStore } from "@/stores/session-store";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { MarkdownFigure } from "./markdown-figure";
import { getCachedPlantUmlSvg, type PlantUmlSvgEntry } from "./plantuml-svg-cache";
import { renderPlantUmlSvg } from "./plantuml-render";

interface PlantUmlPreviewProps {
  source: string;
  isDark?: boolean;
  serverId: string;
}

interface RenderState {
  entry: PlantUmlSvgEntry | null;
  error: string | null;
}

/**
 * Paints a PlantUML fence rendered on the daemon host (local CLI or a locally
 * configured PlantUML server), so diagram source never leaves the machine.
 * Cache hits paint synchronously with the surrounding markdown; misses show a
 * placeholder until the SVG arrives. Failures fall back to the source plus the
 * daemon's (actionable) error text.
 */
export const PlantUmlPreview = memo(function PlantUmlPreview({
  source,
  isDark,
  serverId,
}: PlantUmlPreviewProps) {
  const dark = Boolean(isDark);
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const [state, setState] = useState<RenderState | undefined>(() => {
    const cached = getCachedPlantUmlSvg(serverId, dark, source);
    return cached ? { entry: cached, error: null } : undefined;
  });

  useEffect(() => {
    const cached = getCachedPlantUmlSvg(serverId, dark, source);
    if (cached) {
      setState({ entry: cached, error: null });
      return;
    }
    if (!client) {
      setState({ entry: null, error: "Host is not connected." });
      return;
    }
    let alive = true;
    void renderPlantUmlSvg(serverId, client, source, dark).then((result) => {
      if (!alive) {
        return;
      }
      setState(
        result.ok
          ? { entry: result.entry, error: null }
          : { entry: null, error: result.error },
      );
    });
    return () => {
      alive = false;
    };
    // Failures are not cached, so re-run when the host reconnects: a daemon that
    // lacked PlantUML support at first attempt may now serve the diagram.
  }, [client, dark, isConnected, serverId, source]);

  if (state === undefined) {
    return (
      <View style={[styles.container, styles.placeholder]}>
        <ActivityIndicator size="small" />
      </View>
    );
  }

  if (state.entry === null) {
    return (
      <View style={styles.container} testID="plantuml-preview-error">
        <ScrollView style={styles.errorScroll} nestedScrollEnabled>
          {state.error ? <Text style={styles.errorText}>{state.error}</Text> : null}
          <Text style={styles.sourceText}>{source}</Text>
        </ScrollView>
      </View>
    );
  }

  return <MarkdownFigure entry={state.entry} source={source} testID="plantuml-preview" />;
});

const styles = StyleSheet.create({
  container: {
    marginVertical: 8,
    borderRadius: 8,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(128,128,128,0.2)",
  },
  placeholder: {
    height: 240,
    alignItems: "center",
    justifyContent: "center",
  },
  errorScroll: {
    maxHeight: 200,
  },
  errorText: {
    fontFamily: Fonts.mono,
    fontSize: 12,
    color: "#c0392b",
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  sourceText: {
    fontFamily: Fonts.mono,
    fontSize: 12,
    color: "#8b949e",
    padding: 12,
  },
});
