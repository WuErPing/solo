import React, { useMemo } from "react";
import {
  ActivityIndicator,
  Text,
  View,
} from "react-native";
import { useQuery } from "@tanstack/react-query";
import { StyleSheet } from "react-native-unistyles";
import FitImage from "react-native-fit-image";
import { Buffer } from "buffer";
import { useSessionStore, type ExplorerFile } from "@/stores/session-store";
import { resolveMarkdownFilePath } from "@/utils/markdown-file-path";
import type { AttachmentMetadata } from "@/attachments/types";
import { persistAttachmentFromBase64 } from "@/attachments/service";
import { useAttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { createPreviewAttachmentId, getFileNameFromPath } from "@/attachments/utils";
import { MarkdownFigure } from "./markdown-figure";
import { parseSvgDocument, type SvgDocument } from "./svg-document";

export { resolveMarkdownFilePath as resolveMarkdownImagePath };

const SVG_MIME_TYPE = "image/svg+xml";

/**
 * True when a markdown image reference should be loaded from the workspace
 * instead of the network: the markdown renderer cannot load it itself (it only
 * allows http/https/data URLs, and otherwise prefixes `https://` to the src),
 * and the reference resolves to a file inside the workspace root.
 */
export function isWorkspaceImageReference(
  filePath: string,
  src: string,
  workspaceRoot: string,
  allowedImageHandlers: string[],
): boolean {
  const uri = src.toLowerCase();
  const loadable = allowedImageHandlers.some((value) => uri.startsWith(value.toLowerCase()));
  if (loadable) {
    return false;
  }
  return resolveMarkdownFilePath(filePath, src, workspaceRoot) !== null;
}

function decodeSvgFile(file: ExplorerFile): string | null {
  if (!file.content) {
    return null;
  }
  if (file.encoding === "base64") {
    try {
      return Buffer.from(file.content, "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  return file.content;
}

interface MarkdownFileImageProps {
  src: string;
  alt?: string;
  serverId: string;
  workspaceRoot: string;
  filePath: string;
}

/**
 * Renders a markdown image whose `src` is a workspace-relative path (for
 * example `imgs/architecture.svg`). Use a distinct cache key because the
 * file pane stores a different payload for the same workspace path.
 */
export function MarkdownFileImage({
  src,
  alt,
  serverId,
  workspaceRoot,
  filePath,
}: MarkdownFileImageProps) {
  const resolvedPath = useMemo(
    () => resolveMarkdownFilePath(filePath, src, workspaceRoot),
    [filePath, src, workspaceRoot],
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);

  const query = useQuery({
    queryKey: ["markdownImage", serverId, workspaceRoot, resolvedPath],
    enabled: Boolean(client && resolvedPath),
    queryFn: async (): Promise<{
      svg: SvgDocument | null;
      attachment: AttachmentMetadata | null;
      error: string | null;
    }> => {
      if (!client || !resolvedPath) {
        return { svg: null, attachment: null, error: "Image path is outside the workspace." };
      }
      const payload = await client.exploreFileSystem(workspaceRoot, resolvedPath, "file");
      const file = payload.file ?? null;
      if (!file) {
        return { svg: null, attachment: null, error: payload.error ?? "Image not found." };
      }

      const svgSource =
        file.mimeType === SVG_MIME_TYPE || file.kind === "text" ? decodeSvgFile(file) : null;
      if (svgSource) {
        const parsed = parseSvgDocument(svgSource);
        if (parsed) {
          return { svg: parsed, attachment: null, error: null };
        }
      }

      if (file.kind === "image" && file.mimeType !== SVG_MIME_TYPE && file.content) {
        const attachment = await persistAttachmentFromBase64({
          id: createPreviewAttachmentId({
            mimeType: file.mimeType ?? "image/png",
            path: file.path,
            size: file.size,
            modifiedAt: file.modifiedAt,
            contentLength: file.content.length,
          }),
          base64: file.content,
          mimeType: file.mimeType,
          fileName: getFileNameFromPath(file.path),
        });
        return { svg: null, attachment, error: null };
      }

      return { svg: null, attachment: null, error: payload.error ?? "Image preview unavailable." };
    },
    staleTime: 5_000,
  });

  const attachmentUri = useAttachmentPreviewUrl(query.data?.attachment ?? null);

  if (resolvedPath && query.isLoading) {
    return (
      <View style={styles.placeholder} testID="markdown-file-image-loading">
        <ActivityIndicator size="small" />
      </View>
    );
  }

  const svg = query.data?.svg ?? null;
  if (svg) {
    return (
      <MarkdownFigure entry={svg} source={svg.xml} testID="markdown-file-image-svg"
        label={alt ? "Expand " + alt : "Expand image"} />
    );
  }

  if (attachmentUri) {
    return (
      <View style={styles.figure} testID="markdown-file-image-raster">
        <FitImage
          indicator
          source={{ uri: attachmentUri }}
          accessible={alt ? true : undefined}
          accessibilityLabel={alt ?? undefined}
        />
      </View>
    );
  }

  return (
    <View style={styles.missing} testID="markdown-file-image-missing">
      <Text style={styles.missingText} numberOfLines={2}>
        {alt || resolvedPath || src}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  figure: {
    marginVertical: 8,
    borderRadius: 8,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(128,128,128,0.2)",
  },
  placeholder: {
    height: 120,
    alignItems: "center",
    justifyContent: "center",
  },
  missing: {
    marginVertical: 8,
    padding: theme.spacing[3],
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  missingText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
