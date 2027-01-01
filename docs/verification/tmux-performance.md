# Solo performance checks

Run `make perf-check` from the repository root on macOS or Linux with Go, Node, tmux, the workspace dependencies and Playwright Chromium installed. The runner creates a private tmux directory, builds the local daemon and starts the standard Playwright daemon, relay and Metro stack. It uses a temporary Solo home and synthetic terminal output. It does not require a paired machine.

## Reading the report

- The Go test measures the JSON size of a one-row patch against the original 200-row text. It fails above 5%. The byte counts exclude the common RPC envelope. The benchmarks exercise a rolling window at 200, 1,000 and 5,000 rows.
- `openMs` measures from the Playwright click on an already visible dashboard card until the marker appears in the xterm buffer. It excludes opening the app and finding the host.
- `echoMedianMs` and `echoMaxMs` cover ten sequential keystrokes through the WebSocket, tmux and the synthetic program, back to xterm. `echoBytes` counts all inbound WebSocket bytes during that interval, including unrelated host events.
- `scroll` measures 60 animation frames while moving one xterm line per frame. It reports actual displacement, the 95th percentile frame interval and frames over 32 ms.
- `idleCpuPct` uses the test daemon's CPU time over four seconds after disconnecting the client and waiting 13 seconds for the watcher lease to expire. A zero reading means the sample fell below the process clock's resolution.

Compare medians from at least five runs on the same hardware under similar load. The timings are diagnostics. The automated checks enforce correct echo, actual scrolling, watcher expiry, bounded patch size, reconstruction and fallback behavior.

## Android

Use a separate test installation and synthetic tmux session for measurements. With the terminal open, reset that package's frame counters, scroll up and down several times, then collect the results.

```sh
adb shell dumpsys gfxinfo sh.solo.perf reset
# Perform the same gestures on each build.
adb shell dumpsys gfxinfo sh.solo.perf
adb shell dumpsys meminfo sh.solo.perf
```

Set `SOLO_PERF_ANDROID_PACKAGE=sh.solo.perf` when running `make perf-check` to append the current Android counters. This optional step reads counters only. Report the frame count and sample window alongside jank and percentiles. Check the first visible row before and after scrolling, use Latest to return to the prompt, and check direct input echo. Leave the app in the background for over a minute and confirm that the same pane returns after revalidation.

## Compatibility and scope

The app requests verified captures, Home summaries and provider-only quota refreshes only when the daemon advertises the corresponding capabilities. Earlier hosts retain full captures, full overviews and list refresh. Each connection holds at most one delta base of up to 2 MiB. A different PID, width or base falls back to a complete capture. A failed identity check blocks input.

History grows by 200 lines per request up to 5,000. The reader holds its position while new output arrives. With the input panel hidden, an active history reader suspends polling. Showing input or returning to the live edge first checks the current prompt. The live edge releases the deep history range.

Quota previews are host-specific, exclude raw errors, and expire after six hours or at a quota reset, whichever comes first. Removing a host clears its preview.
