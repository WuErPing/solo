import { router } from "expo-router";

// Unwind a visit from Home. Deep links have no Home entry, so dismissTo replaces them.
export function goHome() {
  router.dismissTo("/home");
}
