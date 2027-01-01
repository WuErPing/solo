#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# The daemon and test processes must resolve the same private tmux socket.
TMUX_TMPDIR="$(mktemp -d /tmp/solo-perf-XXXXXX)"
export TMUX_TMPDIR
unset TMUX E2E_SOLO_HOME E2E_FORK_SOLO_HOME_FROM
trap 'tmux kill-server 2>/dev/null || true; rm -r "$TMUX_TMPDIR"' EXIT
export SOLO_TMUX_PERF=1
go test ./daemon/internal/server -run 'Test(PaneFrameBudget|WatcherLease|TmuxBatchedRead)$' -count=1 -v -bench '^BenchmarkPaneDelta$' -benchtime=150ms
case "$(uname -s)" in
  Darwin) make solo ;;
  Linux) make solo-linux-amd64 ;;
esac
(cd app && npx playwright test tmux-performance.spec.ts)
if [[ -n "${SOLO_PERF_ANDROID_PACKAGE:-}" ]]; then
  adb shell dumpsys gfxinfo "$SOLO_PERF_ANDROID_PACKAGE" | grep -E 'Total frames|Janky frames|percentile:'
  adb shell dumpsys meminfo "$SOLO_PERF_ANDROID_PACKAGE" | grep 'TOTAL PSS'
fi
