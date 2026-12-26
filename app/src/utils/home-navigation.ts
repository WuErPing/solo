import { router, type Href } from "expo-router";

// Unwind a visit from Home. Deep links have no Home entry, so dismissTo replaces them.
export function goHome() {
  router.dismissTo("/home");
}

// A direct link has no previous screen. Replace it so Back cannot loop into it.
export function goBackOrReplace(fallback: Href = "/home") {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}
