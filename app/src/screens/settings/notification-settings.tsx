import { useCallback, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import { SettingsSection } from "@/screens/settings/settings-section";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAppSettings } from "@/hooks/use-settings";
import { ensurePushPermission } from "@/hooks/use-push-token-registration";
import { settingsStyles } from "@/styles/settings";
import * as Notifications from "@/utils/notifications";

const borderedRow = [settingsStyles.row, settingsStyles.rowBorder];

export function NotificationSettings() {
  const { settings, updateSettings } = useAppSettings();
  const [status, setStatus] = useState("");
  const [testing, setTesting] = useState(false);
  const changePreviews = useCallback(
    (enabled: boolean) => {
      void updateSettings({ showNotificationPreviews: enabled }).catch(() =>
        setStatus("Could not save your preference. Try again."),
      );
    },
    [updateSettings],
  );
  const testNotification = useCallback(async () => {
    setTesting(true);
    try {
      if (!(await ensurePushPermission())) {
        setStatus(
          "Notifications are blocked. Allow notifications in device settings and try again.",
        );
        return;
      }
      await Notifications.scheduleNotificationAsync({
        content: {
          title: "Solo test",
          body: "Approval notifications are enabled on this device.",
          data: { soloLocalTest: true },
        },
        trigger: Platform.OS === "android" ? { channelId: "solo-approval" } : null,
      });
      setStatus("Local test sent. If no banner appeared, check your device settings.");
    } catch {
      setStatus("Could not schedule the test. Check your device settings and try again.");
    } finally {
      setTesting(false);
    }
  }, []);
  const openSettings = useCallback(() => {
    void Linking.openSettings().catch(() =>
      setStatus("Open device settings and select Solo → Notifications."),
    );
  }, []);
  return (
    <SettingsSection title="Notifications">
      <View style={settingsStyles.card}>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>Completion previews</Text>
            <Text style={settingsStyles.rowHint}>
              Include assistant text in push notifications, including on the lock screen. Changes
              apply as each updated host connects.
            </Text>
          </View>
          <Switch
            accessibilityLabel="Show completion previews"
            value={settings.showNotificationPreviews ?? false}
            onValueChange={changePreviews}
          />
        </View>
        <View style={borderedRow}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>Delivery</Text>
            <Text style={settingsStyles.rowHint}>
              {Platform.OS === "android"
                ? "Adjust approvals, errors and completions separately in Android notification settings."
                : "Manage notification permissions on this device."}
            </Text>
          </View>
          <Button variant="outline" size="sm" onPress={openSettings}>
            Settings
          </Button>
        </View>
        <View style={borderedRow}>
          <View style={settingsStyles.rowContent}>
            <Text accessibilityLiveRegion="polite" style={settingsStyles.rowHint}>
              {status || "Test the local approval alert without contacting a host."}
            </Text>
          </View>
          <Button variant="outline" size="sm" disabled={testing} onPress={testNotification}>
            Send test
          </Button>
        </View>
      </View>
    </SettingsSection>
  );
}
