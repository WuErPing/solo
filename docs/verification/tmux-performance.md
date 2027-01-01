# Solo performance checks

Run `make perf-check` from the repository root on macOS or Linux with Go, Node, tmux, the workspace dependencies and Playwright Chromium installed. The runner creates a private tmux directory, builds the local daemon and starts the standard Playwright daemon, relay and Metro stack. It uses a temporary Solo home and synthetic terminal output. It does not require a paired machine.

## Reading the report

- `homeMs` starts at browser navigation to the root and ends on the first animation frame with a laid-out Home settings button. It includes development bundle delivery and execution. `bundleMs` reports the longest Metro bundle request. `reloadHomeMs` repeats Home navigation after the bundler has warmed up.
- The Go test measures the JSON size of a one-row patch against the original 200-row text. It fails above 5%. The byte counts exclude the common RPC envelope. A 5,000-line window scrolling by one line must produce a delta under 1 KiB. Unit tests separately enforce the same budget on xterm output and compare buffer contents and cursor positions across repeated scrolls. The benchmarks exercise a rolling window at 200, 1,000 and 5,000 rows.
- `openMs` measures from the Playwright click on an already visible dashboard card until the marker appears in the xterm buffer. It excludes opening the app and finding the host.
- `echoMedianMs` and `echoMaxMs` cover ten sequential keystrokes through the WebSocket, tmux and the synthetic program, back to xterm. `echoBytes` counts all inbound WebSocket bytes during that interval, including unrelated host events.
- `clickToCommitMs` and `keyToCommitMs` use the browser's own clock, from the captured click or keydown to the xterm write callback. The key result is the median of ten samples. Playwright's automation and polling overhead affects `openMs` and `echoMedianMs`. Neither metric measures display scanout.
- `writes`, `misses` and `coalesced` count committed frames, missing patch bases and superseded pending frames in the benchmark. The test injects these counters locally. The delayed test holds capture replies for 180 ms, sends 25 notifications during the first capture and checks the final prompt, peak capture concurrency and total request count.
- `scroll` measures 60 animation frames while moving one xterm line per frame. It reports actual displacement, the 95th percentile frame interval and frames over 32 ms.
- `idleCpuPct` uses the test daemon's CPU time over four seconds after disconnecting the client and waiting 13 seconds for the watcher lease to expire. A zero reading means the sample fell below the process clock's resolution.

Compare medians from at least five runs on the same hardware under similar load. The timings are diagnostics. The automated checks enforce correct echo, actual scrolling, watcher expiry, bounded patch size, reconstruction and fallback behavior.

Use `SOLO_PERF_STRICT=1 make perf-check` on a consistent machine to enforce first Home under 1,500 ms, click to commit under 100 ms and median key to commit under 25 ms. With Android counters enabled the same flag requires fewer than 1% janky frames and a 95th percentile of at most 16 ms. A cold Metro transform can dominate the first Home reading. Report it separately when comparing runs.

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

History grows by 200 lines per request up to 5,000. The graphical console requests a page within four rows of the top. A deliberate pull in a fullscreen application retains its own paging semantics. The reader holds its position while new output arrives. With the input panel hidden, an active history reader suspends polling. Showing input or returning to the live edge first checks the current prompt. The live edge releases the deep history range.

When the cached window matches, a history request reads only the additional page with an overlap plus the most recent 200 history lines and screen rows. Subsequent live updates reuse the prefix for up to five seconds. A periodic full read bounds staleness if a clear and replay recreate an identical suffix between captures. An ambiguous overlap, history reset, full history buffer or resize requires a fresh capture.

### Optional tmux control clients

The default daemon uses adaptive polling and the existing activity watcher. Set `SOLO_TMUX_CONTROL=1` before starting a daemon to allow control mode on compatible clients. The performance script enables it only for its private server. Pass `SOLO_TMUX_CONTROL=0 make perf-check` to measure the default path. The daemon attaches one read-only client per watched session, up to four, without updating the session environment or resizing the window. It reads output notifications to schedule captures and discards their contents. Clients expire after 12 seconds without a refresh. A control client counts as an attachment and can trigger tmux hooks. Sessions with `destroy-unattached` enabled at attach time and unsupported commands fall back to polling. Keep control mode disabled for sessions whose hooks or scripts depend on attachment state.

### Home and Usage

Newer clients opt in to task change hints for two minutes after a Home read. The server shares a summary for up to five seconds or until the next project change. Home also checks every 30 seconds with pending work and every 90 seconds when there is none. Earlier hosts retain the 30-second fallback.

Quota previews are host-specific, exclude raw errors, and expire after six hours or at a quota reset, whichever comes first. Removing a host clears its preview.
