import {
  BottomSheetModal as GorhomBottomSheetModal,
  BottomSheetModalProvider,
  type BottomSheetModalProps,
} from "@gorhom/bottom-sheet";
import { Portal } from "@gorhom/portal";
import React, { createContext, useContext, forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ElementRef } from "react";

type GorhomBottomSheetModalMethods = ElementRef<typeof GorhomBottomSheetModal>;

type IsolatedBottomSheetModalProps = Omit<
  BottomSheetModalProps,
  "enableDismissOnClose" | "stackBehavior"
>;

export type IsolatedBottomSheetModalRef = GorhomBottomSheetModalMethods;

const IsolatedBottomSheetScopeContext = createContext(false);

export const IsolatedBottomSheetModal = forwardRef<
  IsolatedBottomSheetModalRef,
  IsolatedBottomSheetModalProps
>(function IsolatedBottomSheetModal(props, ref) {
  const isNestedSheet = useContext(IsolatedBottomSheetScopeContext);
  const { children, ...bottomSheetProps } = props;
  const scopedChildren =
    typeof children === "function" ? (
      (input: { data?: unknown }) => (
        <IsolatedBottomSheetScopeContext.Provider value={true}>
          {children(input) as React.ReactNode}
        </IsolatedBottomSheetScopeContext.Provider>
      )
    ) : (
      <IsolatedBottomSheetScopeContext.Provider value={true}>
        {children}
      </IsolatedBottomSheetScopeContext.Provider>
    );
  const modal = (
    <GorhomBottomSheetModal
      {...bottomSheetProps}
      ref={ref}
      enableDismissOnClose={false}
      stackBehavior={isNestedSheet ? "push" : "replace"}
    >
      {scopedChildren}
    </GorhomBottomSheetModal>
  );

  if (isNestedSheet) {
    return modal;
  }

  return (
    <Portal hostName="root">
      <BottomSheetModalProvider>{modal}</BottomSheetModalProvider>
    </Portal>
  );
});

export function useIsolatedBottomSheetVisibility({
  visible,
  isEnabled,
  onClose,
}: {
  visible: boolean;
  isEnabled?: boolean;
  onClose: () => void;
}) {
  const modal = useRef<IsolatedBottomSheetModalRef>(null);
  const hasPresentedRef = useRef(false);
  const [attached, setAttached] = useState(false);
  const sheetRef = useCallback((instance: IsolatedBottomSheetModalRef | null) => {
    modal.current = instance;
    setAttached(instance !== null);
  }, []);

  useEffect(() => {
    if (!attached || isEnabled === false) {
      hasPresentedRef.current = false;
      return;
    }
    if (!visible) {
      if (hasPresentedRef.current) modal.current?.close();
      return;
    }
    if (hasPresentedRef.current) {
      modal.current?.snapToIndex(0);
      return;
    }
    // The portal can attach after the first visible render. Wait for that ref
    // and for native layout before presenting, including after a cancelled open.
    const timerId = setTimeout(() => {
      if (!modal.current) return;
      modal.current.present();
      hasPresentedRef.current = true;
    }, 0);
    return () => clearTimeout(timerId);
  }, [attached, isEnabled, visible]);

  // A native close animation may finish with the callback captured before
  // a sibling sheet opened. Only the currently visible sheet can close it.
  const closeVisibleSheet = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    closeVisibleSheet.current = visible && isEnabled !== false ? onClose : null;
    return () => { closeVisibleSheet.current = null; };
  }, [isEnabled, onClose, visible]);
  const handleSheetChange = useCallback((index: number) => {
    if (index === -1) closeVisibleSheet.current?.();
  }, []);

  return {
    sheetRef,
    handleSheetChange,
  };
}
