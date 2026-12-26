/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TmuxPiPager } from "./tmux-pi-pager";
import { TmuxPaneOutput } from "./tmux-pane-output";
import type { TmuxCapturePaneResult } from "@/hooks/use-tmux-capture-pane";

vi.mock("react-native-gesture-handler", () => ({ Gesture: {}, GestureDetector: "div" }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (factory: (theme: unknown) => unknown) => factory({ colors: {} }) },
  useUnistyles: () => ({ theme: { colors: {} } }),
}));
vi.mock("lucide-react-native", () => ({ ArrowDownToLine: () => null }));
vi.mock("@/components/ansi-text-line", () => ({
  AnsiTextLine: ({ segments }: { segments: { text: string }[] }) => <span>{segments[0].text}</span>,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderPager() {
  const child = <div data-testid="pane" />;
  const edges = vi.fn(() => ({ top: true, bottom: false }));
  const props = {
    onPage: vi.fn(async (_key: string) => {}), refetch: vi.fn(), resume: vi.fn(),
    disabled: false, selectMode: false, edges, children: child,
  };
  const view = render(<TmuxPiPager {...props} />);
  const pane = screen.getByTestId("pane");
  const swipe = async (from: number, to: number, x = 0) => {
    const start = { identifier: 1, pageX: 0, pageY: from };
    fireEvent.touchStart(pane, { changedTouches: [start], touches: [start] });
    await act(async () => {
      fireEvent.touchEnd(pane, { changedTouches: [{ identifier: 1, pageX: x, pageY: to }], touches: [] });
    });
  };
  return { props, swipe, ...view };
}

describe("fullscreen Pi history", () => {
  it("pages only on a deliberate vertical pull starting on the matching edge", async () => {
    const { props, swipe } = renderPager();
    await swipe(0, 12);
    await swipe(80, 0);
    await swipe(0, 80, 110);
    props.edges.mockReturnValue({ top: false, bottom: false });
    await swipe(0, 100);
    expect(props.onPage).not.toHaveBeenCalled();
    props.edges.mockReturnValue({ top: true, bottom: false });
    await swipe(0, 110);
    props.edges.mockReturnValue({ top: false, bottom: true });
    await swipe(110, 0);
    expect(props.onPage.mock.calls).toEqual([["PageUp"], ["PageDown"]]);
  });

  it("blocks paging in selection mode or with an unresolved delivery", async () => {
    const { props, swipe, rerender } = renderPager();
    rerender(<TmuxPiPager {...props} selectMode />);
    expect(screen.queryByTestId("tmux-pi-pager")).toBeNull();
    await swipe(0, 110);
    rerender(<TmuxPiPager {...props} disabled />);
    await swipe(0, 110);
    expect(props.onPage).not.toHaveBeenCalled();
  });

  it("releases the previous frame and captures a delayed redraw with Auto off", async () => {
    vi.useFakeTimers();
    const onPage = vi.fn(async (_key: string) => {});
    const capture: TmuxCapturePaneResult = {
      content: "current transcript", isLoading: false, isLoadingMore: false, error: null,
      hasMoreHistory: true, loadMoreHistory: vi.fn(), scrollbackLines: 200, refetch: vi.fn(),
      autoRefresh: false, setAutoRefresh: vi.fn(), defaultBg: null, defaultFg: null, paneCols: 80,
      piPaging: true,
    };
    const props = { identity: "pi-qa", savedScroll: null, selectMode: false,
      terminalColors: { foreground: "#111", background: "#fff" }, onPage, capture };
    const { rerender } = render(<TmuxPaneOutput {...props} />);
    const list = screen.getByTestId("tmux-pane-scroll");
    Object.defineProperty(list, "scrollHeight", { value: 1900 });
    Object.defineProperty(list, "offsetHeight", { value: 500 });
    fireEvent.scroll(list, { target: { scrollTop: 1 } });
    expect(capture.loadMoreHistory).not.toHaveBeenCalled();
    expect(onPage).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByTestId("tmux-page-older")));
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(capture.refetch).toHaveBeenCalledOnce();
    rerender(<TmuxPaneOutput {...props} capture={{ ...capture, content: "earlier output" }} />);
    expect(screen.getByText("earlier output")).toBeDefined();
    await act(async () => fireEvent.click(screen.getByTestId("tmux-page-newer")));
    await act(async () => fireEvent.click(screen.getByTestId("tmux-page-latest")));
    // A web jump to the current bottom may produce no extra scroll event.
    // Dragging down from there should only move within this frame.
    const point = { identifier: 1, pageX: 0, pageY: 0 };
    fireEvent.touchStart(list, { changedTouches: [point], touches: [point] });
    fireEvent.touchEnd(list, { changedTouches: [{ ...point, pageY: 100 }], touches: [] });
    expect(onPage.mock.calls).toEqual([["PageUp"], ["PageDown"], ["C-End"]]);
  });
});
