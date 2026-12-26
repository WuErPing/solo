import { useEffect } from "react";
import { addNetworkStateListener } from "expo-network";
import { AppState } from "react-native";
import { getHostRuntimeStore } from "@/runtime/host-runtime";

// OS-suspended sockets survive foregrounding as half-dead TCP connections: no
// close event fires, so the reconnect backoff never starts and the next RPC
// stalls until its own timeout. Probing on resume collapses that window.
export function useForegroundReconnect(): void {
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        return;
      }
      getHostRuntimeStore().ensureConnectedAll();
    });
    let lastNetwork: string | undefined;
    let internetLost = false;
    const network = addNetworkStateListener(({ isConnected, type, isInternetReachable }) => {
      if (!isConnected) {
        lastNetwork = undefined;
        internetLost = false;
        return;
      }
      // Direct connections can work on a LAN without Internet access.
      const route = type ?? "unknown";
      const restored = internetLost && isInternetReachable === true;
      if (isInternetReachable !== undefined) internetLost = !isInternetReachable;
      if (route === lastNetwork && !restored) return;
      lastNetwork = route;
      if (AppState.currentState === "active") getHostRuntimeStore().ensureConnectedAll();
    });
    return () => {
      network.remove();
      subscription.remove();
    };
  }, []);
}
