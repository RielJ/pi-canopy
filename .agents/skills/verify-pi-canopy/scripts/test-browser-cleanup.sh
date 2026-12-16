#!/usr/bin/env bash
# Regression test for driver.sh browser cleanup. Starts real agent-browser sessions (about 10 s).
#
# The leak it guards: `agent-browser close` run under a different AGENT_BROWSER_SOCKET_DIR than the
# session was opened with prints "Browser closed" and exits 0, but the daemon and its Chrome keep
# running (about 545 MB each). Here every session is opened under a private socket dir and closed
# from the default one, so only the session-name lookup in driver.sh can find it.
#
#   bash .agents/skills/verify-pi-canopy/scripts/test-browser-cleanup.sh
set -euo pipefail
# shellcheck source=driver.sh
source "$(dirname "${BASH_SOURCE[0]}")/driver.sh"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/pi-canopy-cleanup-test.XXXXXX")"
sockets="$tmp/sockets"
mkdir -p "$sockets"
fail=0
check() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; fail=1; fi; }

# open_elsewhere SESSION: open about:blank in SESSION under the private socket dir.
open_elsewhere() {
  local rc=0; AGENT_BROWSER_SOCKET_DIR="$sockets" AGENT_BROWSER_SESSION="$1" ab open about:blank >/dev/null || rc=$?; ((rc == 0)) || echo "open_elsewhere $1: rc $rc" >&2; return "$rc"
}

stamp_a="19990101-000001"
stamp_b="19990101-000002"
session_a="verify-pi-canopy-$stamp_a"
session_b="verify-pi-canopy-$stamp_b"
cleanup_test() {
  close_browsers "$session_a" >/dev/null 2>&1 || true
  close_browsers "$session_b" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup_test EXIT

# A dead process group: a finished background job's pid.
sh -c 'exit 0' &
dead_pgid=$!
wait "$dead_pgid" || true

# 1. cmd_cleanup closes a session opened under another socket dir, plus its -used session.
run_a="$tmp/run-a"
mkdir -p "$run_a"
cat >"$run_a/state.env" <<EOF
RUN_DIR='$run_a'
SCRATCH_HOME='$tmp/not-a-scratch-home'
PORT='1'
ORIGIN='http://127.0.0.1:1'
PGID='$dead_pgid'
BROWSER_SESSION='$session_a'
EOF
open_elsewhere "$session_a"
open_elsewhere "$session_a-used"
check "two daemons running for $session_a before cleanup" \
  "[[ \$(browser_daemons '$session_a' | wc -l | tr -d ' ') == 2 ]]"
chromes="$(for d in $(browser_daemons "$session_a"); do pgrep -P "$d"; done | tr '\n' ' ')"
check "each daemon has its Chrome" "[[ \$(echo $chromes | wc -w | tr -d ' ') -ge 2 ]]"
(unset AGENT_BROWSER_SOCKET_DIR; cmd_cleanup "$run_a") >/dev/null 2>"$tmp/cleanup.err" || true
check "cleanup leaves no daemon for $session_a" "[[ -z \"\$(browser_daemons '$session_a')\" ]]"
check "cleanup leaves no Chrome of $session_a" "(for p in $chromes; do kill -0 \$p 2>/dev/null && exit 1; done; exit 0)"
check "cleanup says it killed what close missed" "grep -q 'outlived close' '$tmp/cleanup.err'"

# 2. The launch sweep closes the browser of a run whose server group is gone, and leaves a run
#    whose server group is alive.
REPO="$tmp/repo"
mkdir -p "$REPO/.pi/verify-runs/$stamp_a" "$REPO/.pi/verify-runs/$stamp_b"
printf "PGID='%s'\n" "$dead_pgid" >"$REPO/.pi/verify-runs/$stamp_a/state.env"
printf "PGID='%s'\n" "$(ps -o pgid= -p $$ | tr -d ' ')" >"$REPO/.pi/verify-runs/$stamp_b/state.env"
open_elsewhere "$session_a"
open_elsewhere "$session_b"
(unset AGENT_BROWSER_SOCKET_DIR; sweep_orphan_browsers) 2>/dev/null
check "sweep closes the orphan of a dead run" "[[ -z \"\$(browser_daemons '$session_a')\" ]]"
check "sweep keeps the browser of a live run" "[[ -n \"\$(browser_daemons '$session_b')\" ]]"

((fail == 0)) && echo "test-browser-cleanup: PASS" || { echo "test-browser-cleanup: FAIL"; exit 1; }
