#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# The daemon and test processes must resolve the same private tmux socket.
TMUX_TMPDIR="$(mktemp -d /tmp/solo-perf-XXXXXX)"
export TMUX_TMPDIR
unset TMUX E2E_SOLO_HOME E2E_FORK_SOLO_HOME_FROM
trap 'tmux kill-server 2>/dev/null || true; rm -r "$TMUX_TMPDIR"' EXIT
export SOLO_TMUX_PERF=1 SOLO_TMUX_CONTROL="${SOLO_TMUX_CONTROL:-1}"
go test ./daemon/internal/server -run 'Test(PaneFrameBudget|RollingFrameBudget|WatcherLease|TmuxBatchedRead|TmuxControlAndHistory|StitchHistory)$' -count=1 -v -bench '^BenchmarkPaneDelta$' -benchtime=150ms
case "$(uname -s)" in
  Darwin) make solo ;;
  Linux) make solo-linux-amd64 ;;
esac
(cd app && npx playwright test tmux-performance.spec.ts)
if [[ -n "${SOLO_PERF_ANDROID_PACKAGE:-}" ]]; then
  counters="$(adb shell dumpsys gfxinfo "$SOLO_PERF_ANDROID_PACKAGE" | tr -d '\r')"
  grep -E 'Total frames|Janky frames|percentile:' <<< "$counters"
  if [[ "${SOLO_PERF_STRICT:-0}" == 1 ]]; then
    awk '
      /Total frames rendered:/ {total=$4}
      /^Janky frames:/ {jank=$3}
      /^95th percentile:/ {p95=$3+0}
      END {exit !(total>0 && jank!="" && jank*100<total && p95>0 && p95<=16)}
    ' <<< "$counters" || { echo "Android frame budget missed or counters unavailable" >&2; exit 1; }
  fi
  adb shell dumpsys meminfo "$SOLO_PERF_ANDROID_PACKAGE" | grep 'TOTAL PSS'
fi
