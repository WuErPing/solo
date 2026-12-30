import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { WebView } from "react-native-webview";
import { PreviewGestureBoundary } from "../preview-gesture-boundary";
import type { FrameProps } from "./page-document";

// Only the outer shell belongs to Solo. Keep the document in a separate
// sandbox even if the user explicitly enables its scripts.
function shell(document: string, scale: number, channel: string) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>body{margin:0;overflow:hidden}iframe{border:0;transform-origin:top left;background:white}</style>
<iframe id="page" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
const frame=document.getElementById('page');
window.resizePage=s=>{frame.style.width=(100/s)+'vw';frame.style.height=(100/s)+'vh';frame.style.transform='scale('+s+')'};
resizePage(${scale});
let control;
window.readerCommand = message => control?.postMessage(message);
addEventListener("message",e=>{
  if(e.source!==frame.contentWindow || e.origin!=="null" || typeof e.data?.text!=="string" || e.data.text.length>2048)return;
  const {channel,type,text}=e.data;
  if (channel!==${JSON.stringify(channel)}) return;
  if (type==="control") {control ??= e.ports[0];return;}
  if(typeof type==="string" && typeof channel==="string" && channel.length<=64)
    window.ReactNativeWebView.postMessage(JSON.stringify({channel,type,text}));
});
frame.srcdoc=${JSON.stringify(document).replace(/</g, "\\u003c")};
</script>`;
}

export function PageFrame({ channel, commands, document, onEvent, onFailure, scale }: FrameProps) {
  const frame = useRef<WebView<object>>(null);
  useImperativeHandle(commands, () => action => {
    const message = JSON.stringify({ type: "solo-zoom", action });
    frame.current?.injectJavaScript(`window.readerCommand?.(${message});true;`);
  }, []);
  // Lay out the frame at the requested viewport before restoring scroll.
  // Subsequent viewport changes must not reload the page.
  const [initialScale] = useState(scale);
  const source = useMemo(() => ({ html: shell(document, initialScale, channel) }), [document, initialScale, channel]);
  const resize = `window.resizePage?.(${scale});true;`;
  const applySize = () => frame.current?.injectJavaScript(resize);
  useEffect(() => { frame.current?.injectJavaScript(resize); }, [resize]);
  return (
    <PreviewGestureBoundary>
      <WebView<object>
        ref={frame}
        testID="preview-webview"
        source={source}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url }) => url === "about:blank" || url === "about:srcdoc"}
        onOpenWindow={() => {}}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        domStorageEnabled={false}
        thirdPartyCookiesEnabled={false}
        sharedCookiesEnabled={false}
        mixedContentMode="never"
        incognito={Platform.OS === "ios"}
        cacheEnabled={false}
        javaScriptEnabled
        nestedScrollEnabled
        setBuiltInZoomControls={false}
        onLoad={applySize}
        onMessage={({ nativeEvent }) => {
          if (nativeEvent.data.length > 8192) return;
          try { onEvent(JSON.parse(nativeEvent.data)); } catch { /* Not an observer message. */ }
        }}
        onError={onFailure}
        onContentProcessDidTerminate={onFailure}
        onRenderProcessGone={onFailure}
      />
    </PreviewGestureBoundary>
  );
}
