import type { ViewInstance } from "react-native";

interface CaptureDevices extends MediaDevices {
  setCaptureHandleConfig?: (config: { handle: string; permittedOrigins: string[] }) => void;
}

interface TabTrack extends MediaStreamTrack {
  getCaptureHandle?: () => { handle: string } | null;
}

// Cross-origin sandbox contents are intentionally not DOM-readable. Ask
// for a browser tab capture, crop to the frame, and end sharing immediately.
export async function capturePreview(view: ViewInstance) {
  const media: CaptureDevices = navigator.mediaDevices;
  if (!media?.getDisplayMedia) throw new Error("Tab capture is unavailable in this browser.");
  const handle = media.setCaptureHandleConfig && crypto.randomUUID();
  let stream: MediaStream | undefined;
  const video = document.createElement("video");
  try {
    if (handle) media.setCaptureHandleConfig?.({ handle, permittedOrigins: [location.origin] });
    stream = await media.getDisplayMedia({
      video: { displaySurface: "browser" }, audio: false, preferCurrentTab: true, surfaceSwitching: "exclude",
    } as DisplayMediaStreamOptions);
    const track: TabTrack = stream.getVideoTracks()[0];
    if (track?.getSettings().displaySurface !== "browser") throw new Error("Select the current Solo tab.");
    if (handle && track.getCaptureHandle?.()?.handle !== handle) throw new Error("Wrong tab selected.");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    const rect = (view as unknown as HTMLElement).getBoundingClientRect();
    const x = video.videoWidth / innerWidth;
    const y = video.videoHeight / innerHeight;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1920 / Math.max(rect.width * x, rect.height * y));
    canvas.width = rect.width * x * scale;
    canvas.height = rect.height * y * scale;
    canvas.getContext("2d")!.drawImage(video, rect.left * x, rect.top * y, rect.width * x, rect.height * y,
      0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
  } finally {
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    if (handle) media.setCaptureHandleConfig?.({ handle: "", permittedOrigins: [] });
  }
}
