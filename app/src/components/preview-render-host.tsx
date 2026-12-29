import React, { useEffect, useMemo, useRef } from "react";
import { Platform, View } from "react-native";
import { WebView } from "react-native-webview";
import type { DocumentRenderer } from "./preview-render";
import { workerDocument, workerRequest, readWorkerReply } from "./preview-worker-protocol";

interface Props {
  renderer: DocumentRenderer;
  onLost: (restart: boolean) => void;
}

// A single hidden renderer per markdown preview. The web view has no server
// connection and only receives one task at a time, with a frame between jobs.
export function PreviewRenderHost({ renderer, onLost }: Props) {
  const ref = useRef<WebView<object>>(null);
  const source = useMemo(() => ({
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    html: workerDocument(require("../../.generated/preview-worker.js") as string),
  }), []);
  const control = useRef<{ message: (text: string) => void; lost: () => void } | null>(null);
  const lost = useRef(onLost);
  useEffect(() => { lost.current = onLost; }, [onLost]);
  useEffect(() => {
    const queue = renderer.queue;
    let ready = false;
    let stopped = false;
    let running: number | undefined;
    let frame = 0;
    let timer = setTimeout(fail, 10000);

    function fail() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      renderer.pump = undefined;
      lost.current(queue.workerLost());
    }

    function pump() {
      if (stopped || !ready || running !== undefined || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const job = queue.take();
        if (!job) return;
        running = job.id;
        timer = setTimeout(fail, 8000);
        ref.current?.injectJavaScript(workerRequest(job.id, job.task));
      });
    }

    function message(text: string) {
      if (stopped) return;
      if (text === "ready" && !ready) {
        clearTimeout(timer);
        ready = true;
        pump();
        return;
      }
      if (running === undefined) return;
      const reply = readWorkerReply(text);
      if (!reply || reply.id !== running) return;
      clearTimeout(timer);
      queue.finish(running, reply.result);
      running = undefined;
      pump();
    }

    renderer.pump = pump;
    control.current = { message, lost: fail };
    return () => {
      stopped = true;
      control.current = null;
      renderer.pump = undefined;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [renderer]);

  const failed = () => control.current?.lost();
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", width: 2, height: 2, opacity: 0.01, overflow: "hidden" }}>
      <WebView<object>
        ref={ref}
        source={source}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
        onOpenWindow={() => {}}
        javaScriptEnabled
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        domStorageEnabled={false}
        cacheEnabled={false}
        incognito={Platform.OS === "ios"}
        thirdPartyCookiesEnabled={false}
        sharedCookiesEnabled={false}
        onMessage={({ nativeEvent }) => control.current?.message(nativeEvent.data)}
        onError={failed}
        onRenderProcessGone={failed}
        onContentProcessDidTerminate={failed}
      />
    </View>
  );
}
