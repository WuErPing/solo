package solo.terminal

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Expo DOM can focus its textarea, but the Android input connection belongs
// to the containing WebView. Only search inside the requesting terminal.
class TerminalFocusModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SoloTerminalFocus")

    AsyncFunction("focus") { tag: Int ->
      val root = appContext.currentActivity?.findViewById<View>(tag)
      val webView = root?.let { findWebView(it) }
      webView != null && webView.isShown && webView.hasWindowFocus() && webView.requestFocus()
    }.runOnQueue(Queues.MAIN)
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        findWebView(view.getChildAt(i))?.let { return it }
      }
    }
    return null
  }
}
