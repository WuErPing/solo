# Push Notification Architecture

## Overview

Solo uses **Expo Push API** as the unified push gateway. Expo abstracts platform differences and routes to APNs (iOS) or FCM (Android) based on the token type. The daemon sends remote notifications. The native app registers its token and can schedule a local approval test. For a device upgrade, see the [Android verification runbook](../release/mobile-app.md).

---

## Token Dependency Chain

`getExpoPushTokenAsync` performs a two-layer token mapping. The Expo server acts
as a middleman between the device native token and the sender.

```
Android device
  └─ FCM SDK registers with Google
       └─ Native FCM token: "fXg3kL9..."
            │
            └─ Expo SDK POSTs to Expo servers
                 https://exp.host/--/api/v2/push/getExpoPushToken
                 body: { deviceToken: "fXg3kL9...", projectId: "72c50384..." }
                      │
                      └─ Expo stores mapping:
                           ExponentPushToken[xxxx]  →  FCM: "fXg3kL9..."
                         Returns ExponentPushToken[xxxx] to the app
```

At send time, the daemon posts `ExponentPushToken[xxxx]` to Expo. Expo looks up
the mapping and calls Google FCM or Apple APNs using its own service credentials.

### Dependency layers

| Layer | Replaceable? | Notes |
|-------|-------------|-------|
| Google FCM | No | Android native push infrastructure; mandatory |
| Apple APNs | No | iOS native push infrastructure; mandatory |
| Expo servers | **Yes — can bypass entirely** | See alternative below |
| `expo-notifications` SDK | Partial | Provides both APIs; keep the SDK, skip Expo servers |

### Bypassing Expo servers

`expo-notifications` exposes a second API that returns the raw native token
directly, without contacting Expo servers:

```ts
// Current: routed through Expo servers
const { data } = await Notifications.getExpoPushTokenAsync({ projectId })
// → "ExponentPushToken[xxxx]"

// Alternative: raw native token, no Expo server involved
const { data } = await Notifications.getDevicePushTokenAsync()
// Android → { type: "fcm",  data: "fXg3kL9..." }
// iOS     → { type: "apns", data: "abc123..." }
```

If the raw token is used, the daemon (`push/service.go`) must:

- Distinguish `fcm` vs `apns` token types
- Hold a FCM Service Account Key and call Google FCM HTTP v1 API directly
- Hold an APNs certificate/key and call APNs HTTP/2 directly
- Re-implement batching, retry, and invalid-token cleanup per platform

The current Expo-based approach offloads all of that to one unified HTTP
endpoint at the cost of a runtime dependency on Expo's cloud service.

---

## Registration and preview privacy

On Android, `usePushTokenRegistration` creates notification channels and checks permission. It can reuse a cached token from `@solo:expo-push-token:<serverId>` while requesting a fresh Expo token. The web client skips registration.

The native client waits for settings to load and sends this message to each connected host. It registers again after reconnecting or when the token or preview preference changes.

```json
{
  "type": "register_push_token",
  "token": "ExponentPushToken[example]",
  "showPreview": false
}
```

`Session.handleRegisterPushToken` stores tokens and per-token preferences in `~/.solo/push-tokens.json`. The persisted store writes a temporary file with mode `0600` and renames it. Keep tokens out of logs and reports.

| Registration on an updated host | Completion body | Android channel |
|---|---|---|
| Legacy token with no recorded preference | Finished working. | Platform default |
| Explicit `showPreview: false` (app default) | Finished working. | Event-specific |
| Explicit `showPreview: true` | Last assistant message, stripped of Markdown and limited to 220 characters, or the generic fallback | Event-specific |

The daemon applies the preference **per token before sending to Expo**. The setting covers completion pushes. It leaves in-app timelines and routing identifiers intact. If enabled, assistant text may appear on the lock screen. Update each daemon and reconnect the phone after changing this setting. An offline host retains its last registered preference, and older daemons may still send assistant text.

## Choosing a delivery path

The WebSocket server subscribes to agent events once per daemon. This keeps remote alerts working when the phone disconnects and avoids a separate push per open WebSocket. Each connected session also handles the stream event for its own in-app UI.

`ComputeNotificationPlan` considers visible clients active within the last 180 seconds, in this order.

1. If any qualifying client is focused on this agent, suppress the alert.
2. Otherwise, if any qualify, set `shouldNotify` for the most recently active visible session.
3. Otherwise, send to registered mobile tokens. This includes errors as well as approvals and completions.

| Reason | Android channel | Default importance | Body with previews off |
|---|---|---|---|
| `permission` | Approvals · `solo-approval` | High | Permission requested. |
| `error` | Errors · `solo-error` | Default | Encountered an error. |
| `finished` | Completions · `solo-finished` | Low | Finished working. |

Expo receives batches of up to 100 messages. Retryable delivery failures allow three attempts in total with 1 s and 2 s delays. The daemon removes tokens on `DeviceNotRegistered` or `InvalidCredentials` tickets. Check credentials if many devices stop receiving pushes together.

## Opening a notification

The routing payload includes `agentId`, `reason`, the originating `serverId` when available and an optional permission `requestId`. On cold start, the app waits for the host store and initial navigation to settle before handling the tap.

| Target | Result |
|---|---|
| Known host with agent and request | Open the agent and mark the matching request with **From notification**. The tap grants no permission. |
| Known host with agent but no request ID | Open the agent without preselecting an approval. |
| Known host offline | Keep the host-specific target and offer **Retry** or **Go to Inbox**. |
| Missing or removed host | Open the global Inbox at `/dashboard`. |
| Local test (`soloLocalTest`) | Allow the local alert in the foreground and ignore it for navigation. |

## Confirming an approval across devices

1. The card shows available host, project and branch context. Broader grants are grouped under **More options · broader permissions**.
2. `respondToPermissionAndWait` sends `agent_permission_response` without queuing it offline. It waits up to 15 seconds for a matching `agent_permission_resolved` or streamed `permission_resolved` event. Both agent and request IDs must match on the selected host.
3. The daemon claims the pending request before calling the provider. Concurrent replies cannot claim it while delivery is in progress. A provider error releases the claim. A successful reply triggers the resolution event.
4. After a missing confirmation the app fetches the agent's pending permissions. A still-pending request allows another explicit decision. A closed request may have expired or been handled elsewhere. If the list is unavailable, reconnect and use **Check status**. The app never replays an approval automatically.

## Diagnosing delivery

- **Settings → General → Notifications → Send test** schedules a local approval alert. Check device permissions and channel settings if it is silent. This check bypasses the host, Expo and FCM.
- To verify remote delivery, use a build with the matching Firebase configuration, reconnect to an updated host, then background all clients and trigger an event. Check the channel, preview visibility and tap destination. Test competing decisions in a disposable session.
- If an older app receives an alert, check which app registered the token. A token remains associated with its original app installation. Connect from Solo to register its own token.

## Implementation references

| Area | Files |
|---|---|
| Registration and settings | [Native hook](../../app/src/hooks/use-push-token-registration.ts), [settings](../../app/src/screens/settings/notification-settings.tsx), [wire type](../../protocol/message_agent_inbound.go), [token store](../../daemon/internal/push/token_store.go) |
| Delivery | [Attention events](../../daemon/internal/server/attention.go), [presence policy](../../daemon/internal/server/attention_policy.go), [Expo client](../../daemon/internal/push/service.go) |
| Navigation | [Notification router](../../app/src/app/_layout.tsx), [route builder](../../app/src/utils/notification-routing.ts) |
| Decisions | [Approval card](../../app/src/components/agent-stream-view.tsx), [request matching](../../app-bridge/src/client/agent-rpc.ts), [host handler](../../daemon/internal/server/session_agent.go) |
