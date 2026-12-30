import type { PreviewDraft } from "@/stores/draft-quote";
import React, { useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import Markdown, {
  MarkdownIt,
  renderRules,
  type ASTNode,
  type RenderRules,
} from "react-native-markdown-display";
import FitImage from "react-native-fit-image";
import { MarkdownFileActions } from "@/components/markdown-file-actions";
import {
  ActivityIndicator,
  Image as RNImage,
  ScrollView as RNScrollView,
  type ScrollViewInstance,
  Text,
  View,
} from "react-native";
import { StyleSheet, UnistylesRuntime, useUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useAppSettings } from "@/hooks/use-settings";
import { useSessionStore, type ExplorerFile } from "@/stores/session-store";
import { useWebScrollViewScrollbar } from "@/components/use-web-scrollbar";
import { useWebScrollbarStyle } from "@/hooks/use-web-scrollbar-style";
import { MarkdownHorizontalBlock } from "./markdown-horizontal-block";
import { PreviewHorizontalScroll } from "./preview-horizontal-scroll";
import { HtmlPreview } from "./preview/html-preview";
import { FileSourceList } from "./file-source-list";
import { highlightSmallSource } from "./source-preview";
import { darkHighlightColors, lightHighlightColors } from "@getsolo/highlight";
import { CodeLine } from "@/components/code-line";
import { lineNumberGutterWidth } from "@/components/code-insets";
import { isRenderedMarkdownFile } from "@/components/file-pane-render-mode";
import { FilePreviewScrollView } from "@/components/file-preview-scroll-view";
import { MarkdownFileImage, isWorkspaceImageReference } from "@/components/markdown-file-image";
import { MarkdownFileLink } from "@/components/markdown-file-link";
import { MermaidPreview } from "@/components/mermaid-preview";
import { PlantUmlPreview } from "@/components/plantuml-preview";
import { PreviewRenderProvider } from "./preview-render";
import { PreviewBoundary } from "./preview-boundary";
import { MarkdownList } from "./markdown-list";
import { MathText } from "@/components/math-text";
import { mathPlugin } from "@/components/markdown-math-plugin";
import {
  createSelectableMarkdownTextRules,
  renderSelectableFence,
} from "@/components/markdown-selectable-rules";
import { GraphicReader, TextReader } from "./preview/document-reader";
import { scaleText } from "./preview/document-tools";
import { isSvgContent } from "@/components/svg-preview-utils";
import { isWeb } from "@/constants/platform";
import { createMarkdownFileStyles } from "@/styles/markdown-styles";
import { MermaidSvgServiceHost } from "@/components/mermaid-svg-service";
import { stripOkfFrontmatter } from "@/utils/strip-okf-frontmatter";
import { splitMarkdownBlocks } from "@/utils/split-markdown-blocks";
import { chunkMarkdownBlocks } from "@/utils/chunk-markdown-blocks";
import { perfLog, perfNow } from "@/utils/perf-log";
import type { AttachmentMetadata } from "@/attachments/types";
import { useAttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { persistAttachmentFromBase64 } from "@/attachments/service";
import { createPreviewAttachmentId, getFileNameFromPath } from "@/attachments/utils";

interface FilePaneProps {
  active?: boolean;
  filePath: string;
  serverId: string;
  workspaceRoot: string;
  onOpenFile?: (filePath: string) => void;
  onNewAgent?: PreviewDraft;
  onNewTmux?: (filePath: string) => void;
}

interface FilePreviewBodyProps extends FilePaneProps {
  active: boolean;
  preview: ExplorerFile | null;
  isLoading: boolean;
  showDesktopWebScrollbar: boolean;
  isMobile: boolean;
  imagePreviewUri: string | null;
  onRefresh?: () => void;
}

function trimNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatFileSize({ size }: { size: number }): string {
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

async function createFilePanePreview(file: ExplorerFile | null): Promise<{
  file: ExplorerFile | null;
  imageAttachment: AttachmentMetadata | null;
}> {
  if (!file || file.kind !== "image" || !file.content) {
    return { file, imageAttachment: null };
  }

  const { content: _content, ...imageFile } = file;
  const imageAttachment = await persistAttachmentFromBase64({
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

  return {
    file: imageFile,
    imageAttachment,
  };
}

interface MemoizedMarkdownBlockProps {
  text: string;
  rules: RenderRules;
  parser: ReturnType<typeof MarkdownIt>;
  style: ReturnType<typeof createMarkdownFileStyles>;
}

const MemoizedMarkdownBlock = React.memo(function MemoizedMarkdownBlock({
  text,
  rules,
  parser,
  style,
}: MemoizedMarkdownBlockProps) {
  return (
    <Markdown style={style} markdownit={parser} rules={rules}>
      {text}
    </Markdown>
  );
});

interface MarkdownFilePreviewProps extends FilePaneProps {
  pagerEnabled: boolean;
  desktopScrollbar: boolean;
  content: string;
  onRefresh?: () => void;
}

/**
 * Rendered-markdown file preview. The document is split into
 * blank-line-separated blocks (fences stay intact) and each block gets its own
 * memoized <Markdown>: a content change re-parses only the blocks that
 * actually changed, and per-block AST keys (unstable across parses by design)
 * never remount untouched siblings — mermaid SVGs and math formulas included.
 * A single shared service renders every mermaid diagram to SVG.
 */
function MarkdownFilePreview({
  active = true,
  content: source,
  serverId,
  filePath,
  workspaceRoot,
  onOpenFile,
  onNewAgent,
  onNewTmux,
  onRefresh,
  pagerEnabled,
  desktopScrollbar,
}: MarkdownFilePreviewProps) {
  const content = useMemo(() => stripOkfFrontmatter(source), [source]);
  const { theme } = useUnistyles();
  const isDark = theme.colorScheme === "dark";
  // Select mode (native only): swaps the text-carrying rules for selectable
  // variants so long-press starts the platform selection UI. Kept behind a
  // toggle because selectable text swallows link taps on Android/iOS.
  const [selectMode, setSelectMode] = React.useState(false);
  // `useUnistyles()` returns a fresh Proxy each render, so keying the style
  // memo (and createMarkdownStyles' WeakMap cache) on it recreates the style
  // object every render. That makes each memoized block re-parse, and since
  // AST node keys are unstable across parses, every embedded preview (mermaid
  // iframe, math) remounts — an infinite flicker loop once a preview reports a
  // new height. Resolve the stable registered theme instead; `useUnistyles()`
  // above still subscribes this component to real theme changes.
  const stableTheme = UnistylesRuntime.getTheme();
  const markdownStyles = useMemo(() => createMarkdownFileStyles(stableTheme), [stableTheme]);
  const markdownParser = useMemo(
    () => MarkdownIt({ typographer: true, linkify: true }).use(mathPlugin),
    [],
  );
  const selectable = useMemo(() => selectMode ? createSelectableMarkdownTextRules() : null, [selectMode]);
  const markdownRules = useMemo(
    () => ({
      ...selectable,
      link: (node: ASTNode, children: React.ReactNode[]) => (
        <MarkdownFileLink
          key={node.key}
          node={node}
          filePath={filePath}
          workspaceRoot={workspaceRoot}
          onOpenFile={onOpenFile}
          style={markdownStyles.link}
          textColor={markdownStyles.body.color}
        >
          {children}
        </MarkdownFileLink>
      ),
      table: (node: ASTNode, children: React.ReactNode[], parents: ASTNode[], styles: Record<string, unknown>) => (
        <MarkdownHorizontalBlock key={node.key} columns={node.children[0]?.children[0]?.children.length}>
          {renderRules.table!(node, children, parents, styles)}
        </MarkdownHorizontalBlock>
      ),
      code_block: (node: ASTNode, children: React.ReactNode[], parents: ASTNode[], styles: Record<string, unknown>, inherited = {}) => {
        const rules = selectable ?? renderRules;
        return (
          <MarkdownHorizontalBlock key={node.key}>
            {rules.code_block!(node, children, parents, styles, inherited)}
          </MarkdownHorizontalBlock>
        );
      },
      fence: (
        node: ASTNode,
        children: React.ReactNode[],
        parentNodes: ASTNode[],
        styles: Record<string, unknown>,
        inheritedStyles = {},
      ) => {
        const sourceInfo = (node as ASTNode & { sourceInfo?: string }).sourceInfo;
        const language = sourceInfo?.trim().split(/\s+/)[0].toLowerCase();
        if (language === "mermaid") {
          return (
            <PreviewBoundary key={node.key} source={node.content}>
              <MermaidPreview source={node.content} isDark={isDark} />
            </PreviewBoundary>
          );
        }
        if (language === "plantuml" || language === "puml") {
          return (
            <PreviewBoundary key={node.key} source={node.content}>
              <PlantUmlPreview
                source={node.content}
                isDark={isDark}
                serverId={serverId}
              />
            </PreviewBoundary>
          );
        }
        return (
          <MarkdownHorizontalBlock key={node.key}>
            {selectMode
              ? renderSelectableFence(node, styles, inheritedStyles)
              : renderRules.fence!(node, children, parentNodes, styles, inheritedStyles)}
          </MarkdownHorizontalBlock>
        );
      },
      // Mirror the library's default image rule but pass `key` directly to JSX.
      // react-native-markdown-display spreads a props object containing `key`
      // into <FitImage {...props} />, which React 19 rejects with a console error.
      image: (
        node: ASTNode,
        children: React.ReactNode[],
        parentNodes: ASTNode[],
        styles: Record<string, unknown>,
        allowedImageHandlers: string[],
        defaultImageHandler: string,
      ) => {
        const { src, alt } = node.attributes as { src?: string; alt?: string };
        const uri = src ?? "";
        const show =
          allowedImageHandlers.filter((value) =>
            uri.toLowerCase().startsWith(value.toLowerCase()),
          ).length > 0;
        // The library's defaultImageHandler is `https://`, so a workspace-relative
        // reference (e.g. `imgs/architecture.svg`) would otherwise be requested as
        // a bogus URL. Hand those to the daemon-backed renderer instead.
        if (isWorkspaceImageReference(filePath, uri, workspaceRoot, allowedImageHandlers)) {
          return (
            <PreviewBoundary key={node.key} source={uri}>
              <MarkdownFileImage
                src={uri}
                alt={alt}
                serverId={serverId}
                workspaceRoot={workspaceRoot}
                filePath={filePath}
              />
            </PreviewBoundary>
          );
        }
        if (!show && !defaultImageHandler) {
          return null;
        }
        return (
          <FitImage
            key={node.key}
            indicator
            style={styles._VIEW_SAFE_image as React.ComponentProps<typeof FitImage>["style"]}
            source={{ uri: show ? uri : `${defaultImageHandler}${uri}` }}
            accessible={alt ? true : undefined}
            accessibilityLabel={alt ?? undefined}
          />
        );
      },
      math_inline: (node: ASTNode) => (
        <PreviewBoundary key={node.key} source={node.content}>
          <MathText tex={node.content} display={false} isDark={isDark} />
        </PreviewBoundary>
      ),
      math_block: (node: ASTNode) => (
        <PreviewBoundary key={node.key} source={node.content}>
          <MathText tex={node.content} display isDark={isDark} />
        </PreviewBoundary>
      ),
    }),
    [isDark, selectMode, selectable, serverId, workspaceRoot, filePath, onOpenFile, markdownStyles],
  );

  const markdownBlocks = useMemo(() => {
    const splitStart = perfNow();
    const blocks = chunkMarkdownBlocks(splitMarkdownBlocks(content));
    perfLog("filepane.markdown.split", {
      ms: Math.round(perfNow() - splitStart),
      blocks: blocks.length,
    });
    return blocks;
  }, [content]);

  const hasMermaid = useMemo(() => /(?:`{3,}|~{3,})[ \t]*mermaid\b/i.test(content), [content]);
  return (
    <View style={styles.markdownPreviewContainer}>
      <TextReader active={active} readingKey={JSON.stringify(["md",serverId,workspaceRoot,filePath])} blocks={markdownBlocks}>
        {({ blocks, zoom, offset, scroll }) => (
          <PreviewRenderProvider>
            <MarkdownList
              key={blocks === markdownBlocks ? "document" : "matches"}
              blocks={blocks}
              offset={offset}
              onPosition={scroll}
              renderBlock={text => (
                <PreviewBoundary source={text}>
                  <MemoizedMarkdownBlock text={text} rules={markdownRules} parser={markdownParser}
                    style={scaleText(markdownStyles,zoom)} />
                </PreviewBoundary>
              )}
              pagerEnabled={pagerEnabled}
              desktopScrollbar={desktopScrollbar}
            />
            {hasMermaid ? <MermaidSvgServiceHost /> : null}
          </PreviewRenderProvider>
        )}
      </TextReader>
      <MarkdownFileActions content={content} filePath={filePath} selectMode={selectMode}
        setSelectMode={setSelectMode} onNewAgent={onNewAgent} onNewTmux={onNewTmux} onRefresh={onRefresh} />
    </View>
  );
}

function missingText(file: ExplorerFile) {
  return file.kind === "text" && file.content == null && file.size > 0;
}

function isDrawing(filePath: string, text: string) {
  return /\.svg$/i.test(filePath) || (!/\.html?$/i.test(filePath) && isSvgContent(text));
}

function FilePreviewBody({
  active,
  preview,
  isLoading,
  showDesktopWebScrollbar,
  isMobile,
  filePath,
  imagePreviewUri,
  serverId,
  workspaceRoot,
  onOpenFile,
  onNewAgent,
  onNewTmux,
  onRefresh,
}: FilePreviewBodyProps) {
  const { theme } = useUnistyles();
  const { settings: appSettings } = useAppSettings();
  const showPagerButtons = isMobile && appSettings.filePreviewPageButtons;
  const isDark = theme.colorScheme === "dark";
  const colorMap = isDark ? darkHighlightColors : lightHighlightColors;
  const baseColor = isDark ? "#c9d1d9" : "#24292f";
  const isMarkdownFile = isRenderedMarkdownFile(filePath);
  const text = preview?.content ?? "";

  const previewScrollRef = useRef<ScrollViewInstance>(null);
  const webScrollbarStyle = useWebScrollbarStyle();
  const scrollbar = useWebScrollViewScrollbar(previewScrollRef, {
    enabled: showDesktopWebScrollbar,
  });

  const highlightedLines = useMemo(() => {
    if (preview?.kind !== "text" || isMarkdownFile) {
      return null;
    }

    return highlightSmallSource(text, filePath);
  }, [isMarkdownFile, preview?.kind, text, filePath]);

  const gutterWidth = useMemo(() => {
    if (!highlightedLines) return 0;
    return lineNumberGutterWidth(highlightedLines.length);
  }, [highlightedLines]);

  const imageSource = useMemo(
    () => (imagePreviewUri ? { uri: imagePreviewUri } : null),
    [imagePreviewUri],
  );

  if (isLoading && !preview) {
    return (
      <View style={styles.centerState}>
        <ActivityIndicator size="small" />
        <Text style={styles.loadingText}>Loading file…</Text>
      </View>
    );
  }

  if (!preview) {
    return (
      <View style={styles.centerState}>
        <Text style={styles.emptyText}>No preview available</Text>
      </View>
    );
  }

  if (missingText(preview)) {
    return (
      <View style={styles.centerState}>
        <Text style={styles.emptyText}>File too large to preview ({formatFileSize(preview)})</Text>
      </View>
    );
  }

  if (preview.kind === "text") {
    if (isMarkdownFile) {
      return (
        <MarkdownFilePreview
          active={active}
          content={text}
          serverId={serverId}
          filePath={filePath}
          workspaceRoot={workspaceRoot}
          onOpenFile={onOpenFile}
          onNewAgent={onNewAgent}
          onNewTmux={onNewTmux}
          onRefresh={onRefresh}
          desktopScrollbar={showDesktopWebScrollbar}
          pagerEnabled={showPagerButtons}
        />
      );
    }

    if (isDrawing(filePath, text)) {
      return (
        <View style={styles.previewScrollContainer}>
          <GraphicReader source={text} active={active} readingKey={JSON.stringify(["svg",serverId,workspaceRoot,filePath])} />
        </View>
      );
    }

    if (!highlightedLines) {
      return (
        <FileSourceList
          key={filePath}
          source={text}
          dark={isDark}
          pagerEnabled={showPagerButtons}
          desktopScrollbar={showDesktopWebScrollbar}
        />
      );
    }
    const lines = highlightedLines;
    const keyedLines = lines.map((tokens, index) => ({
      key: `line-${index}`,
      tokens,
      lineNumber: index + 1,
    }));
    const codeLines = (
      <View>
        {keyedLines.map(({ key, tokens, lineNumber }) => (
          <CodeLine
            key={key}
            tokens={tokens}
            lineNumber={lineNumber}
            gutterWidth={gutterWidth}
            colorMap={colorMap}
            baseColor={baseColor}
          />
        ))}
      </View>
    );

    return (
      <FilePreviewScrollView
        scrollRef={previewScrollRef}
        scrollbar={scrollbar}
        pagerEnabled={showPagerButtons}
        showsVerticalScrollIndicator={!showDesktopWebScrollbar}
      >
        {isMobile ? (
          <View style={styles.previewCodeScrollContent}>{codeLines}</View>
        ) : (
          <PreviewHorizontalScroll
            style={webScrollbarStyle}
            contentContainerStyle={styles.previewCodeScrollContent}
          >
            {codeLines}
          </PreviewHorizontalScroll>
        )}
      </FilePreviewScrollView>
    );
  }

  if (preview.kind === "image") {
    if (!imagePreviewUri) {
      return (
        <View style={styles.centerState}>
          <ActivityIndicator size="small" />
          <Text style={styles.loadingText}>Loading file…</Text>
        </View>
      );
    }

    return (
      <View style={styles.previewScrollContainer}>
        <RNScrollView
          ref={previewScrollRef}
          style={styles.previewContent}
          contentContainerStyle={styles.previewImageScrollContent}
          onLayout={scrollbar.onLayout}
          onScroll={scrollbar.onScroll}
          onContentSizeChange={scrollbar.onContentSizeChange}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={!showDesktopWebScrollbar}
        >
          <RNImage
            source={imageSource ?? undefined}
            style={styles.previewImage}
            resizeMode="contain"
          />
        </RNScrollView>
        {scrollbar.overlay}
      </View>
    );
  }

  return (
    <View style={styles.centerState}>
      <Text style={styles.emptyText}>Binary preview unavailable</Text>
      <Text style={styles.binaryMetaText}>{formatFileSize({ size: preview.size })}</Text>
    </View>
  );
}

export function FilePane(props: FilePaneProps) {
  if (/\.html?$/i.test(props.filePath.trim())) {
    return (
      <View style={styles.container} testID="workspace-file-pane">
        <HtmlPreview
          key={JSON.stringify([props.serverId, props.workspaceRoot, props.filePath])}
          serverId={props.serverId}
          cwd={props.workspaceRoot}
          path={props.filePath}
          onDraft={props.onNewAgent}
          active={props.active ?? true}
          source={(path) => <FileContents {...props} filePath={path} embedded />}
        />
      </View>
    );
  }
  return <FileContents {...props} />;
}

function FileContents({
  embedded,
  active = true,
  serverId,
  workspaceRoot,
  filePath,
  onOpenFile,
  onNewAgent,
  onNewTmux,
}: FilePaneProps & { embedded?: boolean }) {
  const isMobile = useIsCompactFormFactor();
  const showDesktopWebScrollbar = isWeb && !isMobile;

  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const normalizedWorkspaceRoot = useMemo(() => workspaceRoot.trim(), [workspaceRoot]);
  const normalizedFilePath = useMemo(() => trimNonEmpty(filePath), [filePath]);

  const query = useQuery({
    queryKey: [embedded ? "workspaceHtmlSource" : "workspaceFile", serverId, normalizedWorkspaceRoot, normalizedFilePath],
    enabled: Boolean(client && normalizedWorkspaceRoot && normalizedFilePath),
    queryFn: async ({ signal }) => {
      if (!client || !normalizedWorkspaceRoot || !normalizedFilePath) {
        return { file: null as ExplorerFile | null, error: "Host is not connected" };
      }
      if (embedded) {
        const payload = await client.workspaces.previewPage({
          cwd: normalizedWorkspaceRoot, path: normalizedFilePath, scripts: false, sourceOnly: true,
        }, undefined, signal);
        const file: ExplorerFile | null = payload.preview ? {
          kind: "text", encoding: "utf-8", path: normalizedFilePath, modifiedAt: payload.preview.revision,
          content: payload.preview.html, size: payload.preview.html.length,
        } : null;
        return { file, error: payload.error ?? null };
      }
      const payload = await client.exploreFileSystem(
        normalizedWorkspaceRoot,
        normalizedFilePath,
        "file",
      );
      const preview = await createFilePanePreview(payload.file ?? null);
      return {
        file: preview.file,
        imageAttachment: preview.imageAttachment,
        error: payload.error ?? null,
      };
    },
    staleTime: embedded ? 0 : 5_000,
    refetchOnMount: true,
  });
  const imagePreviewUri = useAttachmentPreviewUrl(query.data?.imageAttachment ?? null);

  return (
    <View style={styles.container} testID={embedded ? undefined : "workspace-file-pane"}>
      {query.error ? <Text style={styles.errorText}>{query.error.message}</Text> : null}
      {query.data?.error ? (
        <View style={styles.centerState}>
          <Text style={styles.errorText}>{query.data.error}</Text>
        </View>
      ) : null}

      <FilePreviewBody
        active={active}
        preview={query.data?.file ?? null}
        isLoading={query.isFetching}
        showDesktopWebScrollbar={showDesktopWebScrollbar}
        isMobile={isMobile}
        filePath={filePath}
        imagePreviewUri={imagePreviewUri}
        serverId={serverId}
        workspaceRoot={normalizedWorkspaceRoot}
        onOpenFile={onOpenFile}
        onNewAgent={onNewAgent}
        onNewTmux={onNewTmux}
        onRefresh={() => {
          void query.refetch();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  loadingText: {
    marginTop: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  binaryMetaText: {
    marginTop: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  previewScrollContainer: {
    flex: 1,
    minHeight: 0,
  },
  previewContent: {
    flex: 1,
    minHeight: 0,
  },
  previewCodeScrollContent: {
    padding: theme.spacing[4],
  },
  markdownPreviewContainer: {
    flex: 1,
    minHeight: 0,
  },
  previewImageScrollContent: {
    flexGrow: 1,
    padding: theme.spacing[4],
    alignItems: "center",
    justifyContent: "center",
  },
  previewImage: {
    width: "100%",
    height: 420,
  },
}));
