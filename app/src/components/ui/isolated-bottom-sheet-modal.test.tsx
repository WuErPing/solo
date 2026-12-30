// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import React from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IsolatedBottomSheetModal,
  useIsolatedBottomSheetVisibility,
} from "./isolated-bottom-sheet-modal";

const SNAP_POINTS_50: (string | number)[] = ["50%"];
const SNAP_POINTS_60: (string | number)[] = ["60%"];
const SNAP_POINTS_90: (string | number)[] = ["90%"];

function noop(): void {}

const { modalMethods, modalProps } = vi.hoisted(() => ({
  modalMethods: {
    present: vi.fn(),
    close: vi.fn(),
    snapToIndex: vi.fn(),
    dismiss: vi.fn(),
  },
  modalProps: vi.fn(),
}));

vi.mock("@gorhom/bottom-sheet", async () => {
  const React = await import("react");
  const MockBottomSheetModal = React.forwardRef(
    (props: Record<string, unknown>, ref: React.ForwardedRef<unknown>) => {
      modalProps(props);
      React.useImperativeHandle(ref, () => modalMethods);
      return React.createElement(
        "div",
        { "data-testid": "bottom-sheet" },
        props.children as ReactNode,
      );
    },
  );

  return {
    BottomSheetModal: MockBottomSheetModal,
    BottomSheetModalProvider: ({ children }: { children: ReactNode }) =>
      React.createElement("div", { "data-testid": "bottom-sheet-provider" }, children),
  };
});

vi.mock("@gorhom/portal", async () => {
  const React = await import("react");
  return {
    Portal: ({ children, hostName }: { children: ReactNode; hostName?: string }) =>
      React.createElement("div", { "data-host": hostName, "data-testid": "app-portal" }, children),
  };
});

function Harness({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { sheetRef, handleSheetChange } = useIsolatedBottomSheetVisibility({
    visible,
    onClose,
  });

  return (
    <IsolatedBottomSheetModal
      ref={sheetRef}
      index={0}
      snapPoints={SNAP_POINTS_50}
      onChange={handleSheetChange}
    >
      <div>Sheet content</div>
    </IsolatedBottomSheetModal>
  );
}

describe("IsolatedBottomSheetModal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("forces sheet isolation and keeps modal content mounted while hidden", async () => {
    const onClose = vi.fn();
    const { getByTestId, rerender } = render(<Harness visible={false} onClose={onClose} />);

    expect(getByTestId("app-portal").getAttribute("data-host")).toBe("root");
    expect(modalProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enableDismissOnClose: false,
        stackBehavior: "replace",
      }),
    );
    expect(modalMethods.present).not.toHaveBeenCalled();

    rerender(<Harness visible onClose={onClose} />);
    // present() is deferred — not called synchronously on mount
    expect(modalMethods.present).not.toHaveBeenCalled();
    // wait for the deferred present() to fire
    await vi.advanceTimersByTimeAsync(1);
    expect(modalMethods.present).toHaveBeenCalledTimes(1);

    rerender(<Harness visible={false} onClose={onClose} />);
    expect(modalMethods.close).toHaveBeenCalledTimes(1);
    expect(modalMethods.dismiss).not.toHaveBeenCalled();

    rerender(<Harness visible onClose={onClose} />);
    await vi.advanceTimersByTimeAsync(1);
    expect(modalMethods.present).toHaveBeenCalledTimes(1);
    expect(modalMethods.snapToIndex).toHaveBeenCalledWith(0);
  });

  it("only reports a user close when the sheet was visible", async () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness visible onClose={onClose} />);
    await vi.advanceTimersByTimeAsync(1);

    const latestProps = modalProps.mock.lastCall?.[0] as { onChange: (index: number) => void };
    latestProps.onChange(-1);
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<Harness visible={false} onClose={onClose} />);
    const closedProps = modalProps.mock.lastCall?.[0] as { onChange: (index: number) => void };
    closedProps.onChange(-1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores a close animation callback retained by the old sheet after switching sheets", async () => {
    const closeFlow = vi.fn();
    const { rerender } = render(<Harness visible onClose={closeFlow} />);
    await vi.advanceTimersByTimeAsync(1);
    const previous = modalProps.mock.lastCall?.[0] as { onChange: (index: number) => void };
    rerender(<Harness visible={false} onClose={closeFlow} />);
    previous.onChange(-1);
    expect(closeFlow).not.toHaveBeenCalled();
  });

  it("presents after the portal attaches and a cancelled first open", () => {
    function DelayedSheet({ mount, visible }: { mount: boolean; visible: boolean }) {
      const { sheetRef } = useIsolatedBottomSheetVisibility({ visible, onClose: noop });
      return mount ? (
        <IsolatedBottomSheetModal ref={sheetRef} snapPoints={SNAP_POINTS_50}>
          <div>Sheet content</div>
        </IsolatedBottomSheetModal>
      ) : null;
    }
    const { rerender } = render(<DelayedSheet mount visible />);
    rerender(<DelayedSheet mount={false} visible={false} />);
    vi.runAllTimers();
    expect(modalMethods.present).not.toHaveBeenCalled();
    rerender(<DelayedSheet mount={false} visible />);
    vi.runAllTimers();
    rerender(<DelayedSheet mount visible />);
    vi.runAllTimers();
    expect(modalMethods.present).toHaveBeenCalledTimes(1);
    expect(modalMethods.snapToIndex).not.toHaveBeenCalled();
  });

  it("cancels deferred present when unmounted before frame fires", () => {
    const onClose = vi.fn();
    const { unmount } = render(<Harness visible onClose={onClose} />);

    // present() is deferred — not yet called
    expect(modalMethods.present).not.toHaveBeenCalled();

    // unmount before the frame fires
    unmount();

    // advance past the deferred frame
    vi.advanceTimersByTime(100);

    // present() should never have been called
    expect(modalMethods.present).not.toHaveBeenCalled();
  });

  it("allows nested sheets inside a parent sheet without creating a sibling provider", () => {
    const { getAllByTestId } = render(
      <IsolatedBottomSheetModal index={0} snapPoints={SNAP_POINTS_90}>
        <IsolatedBottomSheetModal index={0} snapPoints={SNAP_POINTS_60} onChange={noop}>
          <div>Nested model picker</div>
        </IsolatedBottomSheetModal>
      </IsolatedBottomSheetModal>,
    );

    expect(getAllByTestId("bottom-sheet-provider")).toHaveLength(1);
    expect(modalProps).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        stackBehavior: "replace",
      }),
    );
    expect(modalProps).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        stackBehavior: "push",
      }),
    );
  });
});
