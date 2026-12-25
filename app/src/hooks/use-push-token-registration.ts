import { useCallback, useEffect, useRef } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "@/utils/notifications";
import Constants from "expo-constants";
import type { DaemonClient } from "@server/client/daemon-client";
import { useAppSettings } from "@/hooks/use-settings";
import { isWeb } from "@/constants/platform";

const STORAGE_PREFIX = "@solo:expo-push-token:";

function getExpoProjectId(): string | null {
  const constants = Constants as unknown as {
    easConfig?: { projectId?: unknown };
    expoConfig?: { extra?: { eas?: { projectId?: unknown } } };
  };
  const fromEas = constants?.easConfig?.projectId;
  if (typeof fromEas === "string" && fromEas.trim()) return fromEas.trim();

  const fromExtra = constants?.expoConfig?.extra?.eas?.projectId;
  if (typeof fromExtra === "string" && fromExtra.trim()) return fromExtra.trim();

  return null;
}

export async function ensurePushPermission(): Promise<boolean> {
  if (Platform.OS === "android") {
    const { AndroidImportance: importance, setNotificationChannelAsync: channel } = Notifications;
    await Promise.all([
      channel("default", { name: "General", importance: importance.DEFAULT }),
      channel("solo-approval", { name: "Approvals", importance: importance.HIGH }),
      channel("solo-error", { name: "Errors", importance: importance.DEFAULT }),
      channel("solo-finished", { name: "Completions", importance: importance.LOW }),
    ]);
  }
  const existing = await Notifications.getPermissionsAsync();
  if (existing.status === "granted") return true;
  if (!existing.canAskAgain) return false;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.status === "granted";
}

export function usePushTokenRegistration(params: { client: DaemonClient; serverId: string }): void {
  const { client, serverId } = params;
  const { settings, isLoading } = useAppSettings();
  const showPreview = settings.showNotificationPreviews ?? false;
  const tokenRef = useRef<string | null>(null);
  const lastSentTokenRef = useRef<string | null>(null);

  const registerIfPossible = useCallback(async () => {
    if (isWeb) return;
    if (!client.isConnected) return;
    const token = tokenRef.current;
    if (!token) return;
    const key = `${token}:${showPreview}`;
    if (isLoading || lastSentTokenRef.current === key) return;
    client.registerPushToken(token, showPreview);
    lastSentTokenRef.current = key;
  }, [client, isLoading, showPreview]);

  useEffect(() => {
    if (isWeb || isLoading) return;

    tokenRef.current = null;
    const storageKey = `${STORAGE_PREFIX}${serverId}`;
    let cancelled = false;

    const run = async () => {
      const granted = await ensurePushPermission();
      if (!granted || cancelled) return;

      const cached = await AsyncStorage.getItem(storageKey);
      if (cancelled) return;
      if (cached && typeof cached === "string") {
        tokenRef.current = cached;
      }

      await registerIfPossible();
      if (cancelled) return;

      const projectId = getExpoProjectId();
      if (!projectId) {
        console.warn("[PushToken] Missing EAS projectId; cannot fetch Expo push token");
        return;
      }

      const result = await Notifications.getExpoPushTokenAsync({ projectId });
      if (cancelled) return;

      const token = result.data;
      if (typeof token !== "string" || !token.trim()) return;

      tokenRef.current = token;
      await AsyncStorage.setItem(storageKey, token);
      if (!cancelled) await registerIfPossible();
    };

    void run().catch((error) => {
      console.warn("[PushToken] Failed to register push token", error);
    });

    return () => {
      cancelled = true;
    };
  }, [registerIfPossible, serverId, isLoading]);

  useEffect(() => {
    const unsubscribe = client.subscribeConnectionStatus((state) => {
      if (state.status === "connected") {
        void registerIfPossible();
      } else {
        // Re-register on the next successful connect.
        lastSentTokenRef.current = null;
      }
    });
    if (client.isConnected) {
      void registerIfPossible();
    }
    return unsubscribe;
  }, [client, registerIfPossible]);
}
