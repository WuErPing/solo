import { useScreenRequest } from "@/hooks/use-screen-request";
import { useIsFocused } from "@/hooks/use-is-focused";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Linking,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { BarcodeScanningResult, BarcodeSettings } from "expo-camera";
import { useHostMutations } from "@/runtime/host-runtime";
import { decodeOfferFragmentPayload, normalizeHostPort } from "@/utils/daemon-endpoints";
import { connectToDaemon } from "@/utils/test-daemon-connection";
import { ConnectionOfferSchema } from "@server/shared/connection-offer";
import {
  extractPairWebRequestFromQrContent,
  isPairWebRequestExpired,
  type PairWebRequest,
} from "@server/shared/pair-web-offer";
import { PairLinkModal } from "@/components/pair-link-modal";
import { PairWebConfirmPanel } from "@/components/pair-web-confirm-panel";
import { buildHostRootRoute, buildSettingsHostRoute } from "@/utils/host-routes";
import { isWeb } from "@/constants/platform";
import { BackHeader } from "@/components/headers/back-header";

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  body: {
    flex: 1,
  },
  scanner: {
    flex: 1,
    flexDirection: "column",
    marginTop: theme.spacing[3],
    gap: theme.spacing[4],
  },
  wideScanner: {
    flexDirection: "row",
    marginBottom: theme.spacing[3],
  },
  cameraWrap: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden" as const,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface2,
  },
  camera: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
  },
  corner: {
    position: "absolute" as const,
    width: "14%",
    height: "14%",
    borderColor: theme.colors.accent,
  },
  cornerTL: {
    left: 0,
    top: 0,
    borderLeftWidth: 4,
    borderTopWidth: 4,
    borderTopLeftRadius: 12,
  },
  cornerTR: {
    right: 0,
    top: 0,
    borderRightWidth: 4,
    borderTopWidth: 4,
    borderTopRightRadius: 12,
  },
  cornerBL: {
    left: 0,
    bottom: 0,
    borderLeftWidth: 4,
    borderBottomWidth: 4,
    borderBottomLeftRadius: 12,
  },
  cornerBR: {
    right: 0,
    bottom: 0,
    borderRightWidth: 4,
    borderBottomWidth: 4,
    borderBottomRightRadius: 12,
  },
  wideHint: {
    width: "32%",
    maxWidth: 280,
    alignSelf: "center",
  },
  helperText: {
    color: theme.colors.foreground,
    textAlign: "center" as const,
    fontSize: theme.fontSize.base,
  },
  permissionCard: {
    marginTop: theme.spacing[6],
    padding: theme.spacing[6],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface2,
    gap: theme.spacing[4],
  },
  permissionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
  },
  permissionBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  permissionButton: {
    alignSelf: "flex-start" as const,
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.palette.blue[500],
  },
  permissionButtonText: {
    color: theme.colors.palette.white,
    fontWeight: theme.fontWeight.semibold,
  },
}));

type ScannedPairingTarget =
  | { kind: "daemon-offer"; url: string }
  | { kind: "pair-web"; request: PairWebRequest };

function extractPairingTargetFromScan(result: BarcodeScanningResult): ScannedPairingTarget | null {
  const raw = typeof result.data === "string" ? result.data.trim() : "";
  if (!raw) return null;

  const pairWebRequest = extractPairWebRequestFromQrContent(raw);
  if (pairWebRequest) return { kind: "pair-web", request: pairWebRequest };

  if (raw.includes("#offer=")) return { kind: "daemon-offer", url: raw };

  return null;
}

export default function PairScanScreen() {
  const focused = useIsFocused();
  return focused ? <Scanner /> : null;
}

function Scanner() {
  const { begin, cancel } = useScreenRequest(true);
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const router = useRouter();
  const params = useLocalSearchParams<{
    source?: string;
  }>();
  const source = typeof params.source === "string" ? params.source : "settings";
  const { upsertConnectionFromOfferUrl: upsertDaemonFromOfferUrl } = useHostMutations();

  const [permission, requestPermission] = useCameraPermissions();
  const [pasteOpen, setPasteOpen] = useState(false);
  const [isPairing, setIsPairing] = useState(false);
  const [frameSize, setFrameSize] = useState(0);
  const [pairWebRequest, setPairWebRequest] = useState<PairWebRequest | null>(null);
  const lastScannedRef = useRef<string | null>(null);

  const navigateToPairedHost = useCallback(
    (serverId: string) => {
      if (source === "onboarding") {
        router.replace(buildHostRootRoute(serverId));
        return;
      }
      router.replace(buildSettingsHostRoute(serverId));
    },
    [router, source],
  );

  const closeToSource = useCallback(() => {
    cancel();
    try {
      router.back();
    } catch {
      router.replace("/" as Href);
    }
  }, [router, cancel]);

  useEffect(() => {
    if (isWeb) return;
    if (permission?.status !== "undetermined") return;
    void requestPermission().catch(() => undefined);
  }, [permission, requestPermission]);

  const handleScan = useCallback(
    async (result: BarcodeScanningResult) => {
      if (isPairing || pairWebRequest) return;

      let target: ScannedPairingTarget | null = null;
      try {
        target = extractPairingTargetFromScan(result);
      } catch (error) {
        const raw = typeof result.data === "string" ? result.data.trim() : "";
        if (lastScannedRef.current === raw) return;
        lastScannedRef.current = raw;
        const message = error instanceof Error ? error.message : "Unrecognized pairing QR code";
        Alert.alert("Invalid QR code", message);
        return;
      }
      if (!target) return;

      const dedupeKey =
        target.kind === "daemon-offer" ? target.url : `pair-web:${target.request.pairingId}`;
      if (lastScannedRef.current === dedupeKey) return;
      lastScannedRef.current = dedupeKey;

      if (target.kind === "pair-web") {
        if (isPairWebRequestExpired(target.request)) {
          lastScannedRef.current = null;
          Alert.alert(
            "QR code expired",
            "Ask the browser to generate a new QR code, then scan again.",
          );
          return;
        }
        setPairWebRequest(target.request);
        return;
      }

      const request = begin();
      if (!request) return;
      const offerUrl = target.url;
      try {
        setIsPairing(true);
        const idx = offerUrl.indexOf("#offer=");
        const encoded = offerUrl.slice(idx + "#offer=".length).trim();
        const offerPayload = decodeOfferFragmentPayload(encoded);
        const offer = ConnectionOfferSchema.parse(offerPayload);

        const { client, hostname } = await connectToDaemon(
          {
            id: "probe",
            type: "relay",
            relayEndpoint: normalizeHostPort(offer.relay.endpoint),
            daemonPublicKeyB64: offer.daemonPublicKeyB64,
          },
          { serverId: offer.serverId },
        );
        await client.close().catch(() => undefined);

        if (request.signal.aborted) return;
        const profile = await upsertDaemonFromOfferUrl(offerUrl, hostname ?? undefined);

        if (!request.signal.aborted) navigateToPairedHost(profile.serverId);
      } catch (error) {
        if (request.signal.aborted) return;
        lastScannedRef.current = null;
        const message = error instanceof Error ? error.message : "Unable to pair host";
        Alert.alert("Error", message);
      } finally {
        request.finish();
        if (!request.signal.aborted) setIsPairing(false);
      }
    },
    [begin, isPairing, pairWebRequest, navigateToPairedHost, upsertDaemonFromOfferUrl],
  );

  const handleCancelPairWeb = useCallback(() => {
    setPairWebRequest(null);
    lastScannedRef.current = null;
  }, []);

  const handleRequestPermission = useCallback(() => {
    if (permission && !permission.canAskAgain) {
      void Linking.openSettings().catch(() =>
        Alert.alert("Open system settings to grant camera access."),
      );
      return;
    }
    void requestPermission().catch(() => setPasteOpen(true));
  }, [permission, requestPermission]);

  const openPaste = useCallback(() => setPasteOpen(true), []);
  const closePaste = useCallback(() => setPasteOpen(false), []);
  const handleLinkSaved = useCallback(
    ({ serverId }: { serverId: string }) => {
      setPasteOpen(false);
      navigateToPairedHost(serverId);
    },
    [navigateToPairedHost],
  );

  const handlePreviewLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    // The shorter axis changes on rotation and when the instructions wrap.
    setFrameSize(Math.min(320, Math.floor(Math.min(layout.width, layout.height) * 0.84)));
  }, []);
  const frameStyle = useMemo(() => ({ width: frameSize, height: frameSize }), [frameSize]);
  const bodyStyle = useMemo(
    () => [
      styles.body,
      {
        paddingLeft: Math.max(insets.left, theme.spacing[6]),
        paddingRight: Math.max(insets.right, theme.spacing[6]),
        paddingBottom: insets.bottom + theme.spacing[6],
      },
    ],
    [insets.bottom, insets.left, insets.right, theme.spacing],
  );

  if (isWeb) {
    return (
      <View style={styles.container}>
        <BackHeader title="Scan QR" onBack={closeToSource} />
        <View style={bodyStyle}>
          <View style={styles.permissionCard}>
            <Text style={styles.permissionTitle}>Not available on web</Text>
            <Text style={styles.permissionBody}>
              {`QR scanning isn't supported in the web build. Use "Paste link" instead.`}
            </Text>
            <Pressable style={styles.permissionButton} onPress={closeToSource}>
              <Text style={styles.permissionButtonText}>Back to Settings</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  const granted = Boolean(permission?.granted);

  return (
    <View style={styles.container}>
      <BackHeader
        title={pairWebRequest ? "Approve web sign-in" : "Scan QR"}
        onBack={pairWebRequest ? handleCancelPairWeb : closeToSource}
      />

      <View style={bodyStyle}>
        {pairWebRequest ? (
          <PairWebConfirmPanel
            request={pairWebRequest}
            onCancel={handleCancelPairWeb}
            onDone={closeToSource}
          />
        ) : !granted ? (
          <View style={styles.permissionCard}>
            <Text style={styles.permissionTitle}>Camera permission</Text>
            <Text style={styles.permissionBody}>
              Run solo-cli daemon pair on your computer. Scan the QR code or paste the pairing link
              below.
            </Text>
            <Pressable style={styles.permissionButton} onPress={handleRequestPermission}>
              <Text style={styles.permissionButtonText}>
                {permission && !permission.canAskAgain ? "Open settings" : "Grant permission"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.permissionButton}
              onPress={openPaste}
              testID="scan-paste-link"
            >
              <Text style={styles.permissionButtonText}>Paste pairing link</Text>
            </Pressable>
            <PairLinkModal visible={pasteOpen} onClose={closePaste} onSaved={handleLinkSaved} />
          </View>
        ) : (
          <View style={landscape ? WIDE_SCANNER_STYLE : styles.scanner}>
            <View
              style={styles.cameraWrap}
              onLayout={handlePreviewLayout}
              testID="pair-scan-preview"
            >
              <CameraView
                style={styles.camera}
                facing="back"
                barcodeScannerSettings={BARCODE_SCANNER_SETTINGS}
                onBarcodeScanned={handleScan}
              />
              <View style={styles.overlay} pointerEvents="none">
                {frameSize > 0 && (
                  <View style={frameStyle} testID="pair-scan-frame">
                    <View style={CORNER_TL_STYLE} />
                    <View style={CORNER_TR_STYLE} />
                    <View style={CORNER_BL_STYLE} />
                    <View style={CORNER_BR_STYLE} />
                  </View>
                )}
              </View>
            </View>
            <Text
              style={landscape ? WIDE_HINT_STYLE : styles.helperText}
              accessibilityLiveRegion="polite"
              testID="pair-scan-hint"
            >
              {isPairing
                ? "Pairing…"
                : source === "onboarding"
                  ? "Scan the QR code from solo-cli daemon pair"
                  : "Scan a Solo pairing or browser sign-in code"}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const BARCODE_SCANNER_SETTINGS: BarcodeSettings = { barcodeTypes: ["qr"] };
const WIDE_SCANNER_STYLE = [styles.scanner, styles.wideScanner];
const WIDE_HINT_STYLE = [styles.helperText, styles.wideHint];
const CORNER_TL_STYLE = [styles.corner, styles.cornerTL];
const CORNER_TR_STYLE = [styles.corner, styles.cornerTR];
const CORNER_BL_STYLE = [styles.corner, styles.cornerBL];
const CORNER_BR_STYLE = [styles.corner, styles.cornerBR];
