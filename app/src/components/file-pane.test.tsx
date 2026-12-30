/**
 * @vitest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FilePane } from "@/components/file-pane";

vi.mock("./preview/html-preview", () => ({
  HtmlPreview: ({ source, path }: { source: (path: string) => React.ReactNode; path: string }) => source(path),
}));

const previewPageMock = vi.hoisted(() => vi.fn());
const exploreFileSystemMock = vi.hoisted(() => vi.fn());

vi.mock("react-native-unistyles", () => {
  const mockTheme = {
    colorScheme: "light",
    colors: {
      surface0: "#fff",
      surface1: "#eee",
      border: "#ccc",
      foreground: "#111",
      foregroundMuted: "#666",
      background: "#fff",
      primary: "#00f",
    },
  };
  return {
    StyleSheet: {
      create: (factory: unknown) =>
        typeof factory === "function"
          ? factory({
              colors: {
                surface0: "#fff",
                surface1: "#eee",
                border: "#ccc",
                foreground: "#111",
                foregroundMuted: "#666",
                destructive: "#f00",
                background: "#fff",
                primary: "#00f",
              },
              spacing: { 2: 8, 3: 12, 4: 16 },
              fontSize: { sm: 13 },
            })
          : factory,
    },
    UnistylesRuntime: {
      getTheme: () => mockTheme,
    },
    useUnistyles: () => ({ theme: mockTheme }),
  };
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({top:0, right:0, bottom:0, left:0}),
}));
vi.mock("./preview/reader-frame", () => ({ ReaderFrame: () => null }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {getItem: async () => null, setItem: async () => {}},
}));

vi.mock("react-native-fit-image", () => ({
  default: () => null,
}));

vi.mock("lucide-react-native", () => ({
  Maximize2: () => null, Minimize2: () => null, Search: () => null, X: () => null,
  ZoomIn: () => null, ZoomOut: () => null, RotateCw: () => null,
  TextSelect: () => null,
  SquarePen: () => null,
  SquareTerminal: () => null,
  RefreshCw: () => null,
}));

vi.mock("@/components/mermaid-preview", () => ({ MermaidPreview: () => null }));
vi.mock("@/components/mermaid-svg-service", () => ({ MermaidSvgServiceHost: () => null }));
vi.mock("@/components/plantuml-preview", () => ({ PlantUmlPreview: () => null }));
vi.mock("@/components/math-text", () => ({ MathText: () => null }));
vi.mock("@/components/svg-preview", () => ({ SvgPreview: () => null }));
// Pulls in the gesture/reanimated lightbox chain, which cannot load in the
// node test environment; covered by markdown-file-image.test.tsx.
vi.mock("@/components/markdown-file-image", () => ({
  MarkdownFileImage: () => null,
  isWorkspaceImageReference: () => false,
}));
vi.mock("@/attachments/service", () => ({ persistAttachmentFromBase64: vi.fn() }));

vi.mock("react-native-markdown-display", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  MarkdownIt: () => ({ use: () => ({}) }),
  renderRules: {},
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        server: {
          client: { exploreFileSystem: exploreFileSystemMock, workspaces: { previewPage: previewPageMock } },
        },
      },
    }),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { filePreviewPageButtons: false } }),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));

vi.mock("@/constants/platform", () => ({
  isWeb: true,
  isNative: false,
  isDev: false,
}));

vi.mock("@/components/file-preview-scroll-view", async (importOriginal) => ({
  ...await importOriginal<typeof import("./file-preview-scroll-view")>(),
  FilePreviewScrollView: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/use-web-scrollbar", () => ({
  useWebScrollViewScrollbar: () => ({}),
}));

vi.mock("@/hooks/use-web-scrollbar-style", () => ({
  useWebScrollbarStyle: () => ({}),
}));

vi.mock("@/styles/markdown-styles", () => ({
  createMarkdownFileStyles: () => ({}),
}));

vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: () => null,
}));

function renderFilePane(filePath: string, onNewAgent = vi.fn(), onNewTmux = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <FilePane
        serverId="server"
        workspaceRoot="/repo"
        filePath={filePath}
        onNewAgent={onNewAgent}
        onNewTmux={onNewTmux}
      />
    </QueryClientProvider>,
  );
  return { ...result, onNewAgent, onNewTmux, queryClient };
}

describe("FilePane markdown preview", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    exploreFileSystemMock.mockReset();
    exploreFileSystemMock.mockResolvedValue({
      file: {
        kind: "text",
        path: "docs/guide.md",
        content: "# Guide",
        size: 7,
        modifiedAt: 1,
      },
    });
  });

  it("opens SVG files with a prolog and single-quoted namespace in the graphic reader", async () => {
    const content = "<?xml version='1.0'?><!-- image --><svg xmlns='http://www.w3.org/2000/svg'/>";
    exploreFileSystemMock.mockResolvedValueOnce({
      file: { kind: "text", path: "graphic.svg", content, size: content.length, modifiedAt: 1 },
    });
    const { queryClient } = renderFilePane("graphic.svg");
    expect(await screen.findByTestId("svg-preview")).toBeTruthy();
    queryClient.clear();
  });

  it("renders the body without OKF metadata and keeps the full file in the cache", async () => {
    const content = "---\ntitle: Internal title\ntype: Guide\ntags: [demo]\n---\n# Guide";
    exploreFileSystemMock.mockResolvedValueOnce({
      file: { kind: "text", path: "docs/guide.md", content, size: content.length, modifiedAt: 1 },
    });
    const { queryClient } = renderFilePane("docs/guide.md");

    await screen.findByTestId("markdown-refresh");
    expect(screen.getByTestId("workspace-file-pane").textContent).not.toContain("Internal title");
    expect(screen.getByText("# Guide")).toBeTruthy();
    const cached = queryClient.getQueryData(["workspaceFile", "server", "/repo", "docs/guide.md"]);
    expect(cached).toMatchObject({ file: { content } });
    queryClient.clear();
  });

  it("does not mount the far end of a formula-heavy preview on first paint", async () => {
    const content = Array.from({ length: 1000 }, (_, i) => "$$ x_{" + i + "} $$").join("\n\n");
    exploreFileSystemMock.mockResolvedValueOnce({
      file: { kind: "text", path: "math.md", content, size: content.length, modifiedAt: 1 },
    });
    const { queryClient } = renderFilePane("math.md");
    await screen.findByTestId("markdown-refresh");
    const body = screen.getByTestId("workspace-file-pane").textContent;
    expect(body).toContain("x_{0}");
    expect(body).not.toContain("x_{95}");
    queryClient.clear();
  });

  it("opens a new agent with the previewed markdown file", async () => {
    const { onNewAgent, queryClient } = renderFilePane("docs/guide.md");

    fireEvent.click(await screen.findByTestId("markdown-new-agent"));

    expect(onNewAgent).toHaveBeenCalledWith("docs/guide.md");
    queryClient.clear();
  });

  it("opens the tmux agent picker with the previewed markdown file", async () => {
    const { onNewTmux, queryClient } = renderFilePane("docs/guide.md");

    fireEvent.click(await screen.findByTestId("markdown-new-tmux"));

    expect(onNewTmux).toHaveBeenCalledWith("docs/guide.md");
    queryClient.clear();
  });

  it("hides the tmux button when no handler is provided", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FilePane serverId="server" workspaceRoot="/repo" filePath="docs/guide.md" />
      </QueryClientProvider>,
    );

    await screen.findByTestId("markdown-refresh");
    expect(screen.queryByTestId("markdown-new-tmux")).toBeNull();
    queryClient.clear();
  });

  it("refetches the file when the refresh button is pressed", async () => {
    const { queryClient } = renderFilePane("docs/guide.md");

    fireEvent.click(await screen.findByTestId("markdown-refresh"));

    await vi.waitFor(() => {
      expect(exploreFileSystemMock).toHaveBeenCalledTimes(2);
    });
    queryClient.clear();
  });
});

describe("FilePane source preview", () => {
  afterEach(cleanup);

  it("opens large HTML without mounting every line or interpreting the markup", async () => {
    const content = '<script>window.untrusted = 1</script>\n' + '<p class="row">Hello</p>\n'.repeat(2000) + 'LAST_LINE';
    previewPageMock.mockResolvedValueOnce({ preview: { html: content, revision: "1" } });
    const { queryClient } = renderFilePane("report.html");
    const list = await screen.findByTestId("file-source-list");
    expect(previewPageMock).toHaveBeenCalledWith({
      cwd: "/repo", path: "report.html", scripts: false, sourceOnly: true,
    }, undefined, expect.anything());
    expect(list.textContent).toContain("<script>window.untrusted");
    expect(list.textContent).not.toContain("LAST_LINE");
    expect(list.querySelector("script")).toBeNull();
    expect(list.querySelectorAll("*").length).toBeLessThan(1000);
    queryClient.clear();
  });

  it("explains why a nonempty file without a payload cannot be previewed", async () => {
    exploreFileSystemMock.mockResolvedValueOnce({
      file: { kind: "text", path: "big.txt", size: 12 * 1024 * 1024, modifiedAt: "2" },
    });
    const { queryClient } = renderFilePane("big.txt");
    expect(await screen.findByText(/too large to preview/i)).toBeTruthy();
    queryClient.clear();
  });
});
