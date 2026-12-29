import React, { memo, useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Fonts } from "@/constants/theme";
import { MarkdownFigure } from "./markdown-figure";
import { getCachedMermaidSvg, type MermaidSvgEntry } from "./mermaid-svg-cache";
import { renderMermaidSvg } from "./mermaid-svg-service";
import { perfLog, perfNow } from "@/utils/perf-log";

interface MermaidPreviewProps {
  source: string;
  isDark?: boolean;
}

/**
 * Paints a mermaid diagram rendered to SVG by the shared service
 * (MermaidSvgServiceHost). Cache hits paint synchronously in the same pass as
 * the surrounding markdown; misses show a lightweight placeholder until the
 * SVG arrives — no per-diagram WebView, no CDN fetch, no fixed 400px box.
 */
export const MermaidPreview = memo(function MermaidPreview({
  source,
  isDark,
}: MermaidPreviewProps) {
  const themeName = isDark ? "dark" : "default";
  const [entry, setEntry] = useState<MermaidSvgEntry | null | undefined>(() =>
    getCachedMermaidSvg(themeName, source),
  );

  useEffect(() => {
    const cached = getCachedMermaidSvg(themeName, source);
    if (cached !== undefined) {
      setEntry(cached);
      return;
    }
    let alive = true;
    const startedAt = perfNow();
    void renderMermaidSvg(source, themeName).then((result) => {
      if (!alive) {
        return;
      }
      perfLog("mermaid.preview.resolved", {
        ms: Math.round(perfNow() - startedAt),
        ok: result != null,
      });
      setEntry(result);
    });
    return () => {
      alive = false;
    };
  }, [source, themeName]);

  if (entry === undefined) {
    return (
      <View style={[styles.container, styles.placeholder]}>
        <ActivityIndicator size="small" />
      </View>
    );
  }

  if (entry === null) {
    return (
      <View style={styles.container}>
        <ScrollView style={styles.errorScroll} nestedScrollEnabled>
          <Text style={styles.errorText}>{source}</Text>
        </ScrollView>
      </View>
    );
  }

  return <MarkdownFigure entry={entry} source={source} testID="mermaid-preview" />;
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
    padding: 12,
  },
});
