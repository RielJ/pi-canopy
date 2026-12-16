#!/usr/bin/env bash
# verify-pi-canopy driver. Subcommands:
#   launch            start `just start-faux` on a throwaway HOME and a free port; prints RUN_DIR
#   doctor  RUN_DIR   read-only: is this instance ours, up, and serving the built web app?
#   pair    RUN_DIR   open the printed pair link in the run's agent-browser session
#   shot    RUN_DIR NAME   screenshot into RUN_DIR/NAME.png
#   cleanup RUN_DIR   stop the server and browser this run started; keeps RUN_DIR evidence
#
# Evidence lives in RUN_DIR = <repo>/.pi/verify-runs/<timestamp>/ (git-ignored globally).
# Scratch (throwaway HOME, temp git repo) lives under $TMPDIR and is removed by cleanup.
#
# Sourcing this file defines the functions (with_timeout, ab, ab_shot, cmd_*) and nothing else:
# no shell options change and no subcommand runs. journey.sh sources it.
#
# Every agent-browser call runs under a time limit (macOS has no `timeout`):
#   AB_TIMEOUT_S       per command, default 30
#   AB_SHOT_TIMEOUT_S  per screenshot attempt, default 20; a failed screenshot is retried once

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
READY_TIMEOUT_S="${READY_TIMEOUT_S:-120}"
AB_TIMEOUT_S="${AB_TIMEOUT_S:-30}"
AB_SHOT_TIMEOUT_S="${AB_SHOT_TIMEOUT_S:-20}"

die() { echo "driver: $*" >&2; exit 1; }

# with_timeout SECS CMD...: run CMD, killed after SECS. Exit 124 on timeout, 127 if CMD is not
# found, else CMD's status. Uses gtimeout (Homebrew coreutils) or GNU timeout when present, else
# perl (macOS has no `timeout`). Both stop CMD's whole process group, so a child that holds
# stdout open cannot keep a `$(...)` waiting after the limit. CMD's stdin is /dev/null: in its
# own (background) process group, a read from the terminal would stop it with SIGTTIN until the
# limit, and no driven command reads stdin.
with_timeout() {
  local secs="${1:?with_timeout SECS CMD...}"
  shift
  if command -v gtimeout >/dev/null 2>&1; then
    gtimeout -k 5 "$secs" "$@"
  elif command -v timeout >/dev/null 2>&1; then
    timeout -k 5 "$secs" "$@"
  else
    perl -e "$WITH_TIMEOUT_PL" "$secs" "$@"
  fi </dev/null
}

# CMD runs in its own process group. On the alarm: SIGTERM to the group, SIGKILL after 2 s.
# INT and TERM sent to perl are passed on to the group too.
WITH_TIMEOUT_PL='
use POSIX ":sys_wait_h";
my $secs = shift;
my $pid = fork;
die "with_timeout: fork: $!\n" unless defined $pid;
if ($pid == 0) {
  setpgrp(0, 0);
  exec { $ARGV[0] } @ARGV or do { print STDERR "with_timeout: exec $ARGV[0]: $!\n"; POSIX::_exit(127) };
}
sub stop {
  kill "TERM", -$pid;
  for (1 .. 20) { return if waitpid($pid, WNOHANG) == $pid; select(undef, undef, undef, 0.1) }
  kill "KILL", -$pid;
  waitpid($pid, 0);
}
$SIG{INT} = $SIG{TERM} = sub { stop(); exit 130 };
$SIG{ALRM} = sub { stop(); exit 124 };
alarm $secs;
waitpid($pid, 0);
alarm 0;
exit(($? & 127) ? 128 + ($? & 127) : $? >> 8);
'

# agent-browser with the per-command limit. Never call agent-browser without one.
ab() { with_timeout "$AB_TIMEOUT_S" agent-browser "$@"; }

# ab_shot PATH: screenshot, retried once ("CDP command timed out: Page.captureScreenshot" is
# usually transient). After a second failure prints `FAIL screenshot-timeout PATH: <error>` (or
# screenshot-error) on stderr and returns 1; the caller decides whether to go on.
ab_shot() {
  local path="${1:?ab_shot PATH}" out rc attempt
  for attempt in 1 2; do
    rc=0
    out="$(with_timeout "$AB_SHOT_TIMEOUT_S" agent-browser screenshot "$path" 2>&1)" || rc=$?
    ((rc == 0)) && return 0
    ((attempt == 1)) && echo "ab_shot: attempt 1 failed (rc $rc), retrying: ${out//$'\n'/ }" >&2
  done
  local kind=screenshot-error
  if ((rc == 124)) || [[ "$out" == *"timed out"* ]]; then kind=screenshot-timeout; fi
  [[ "$rc" == 124 && -z "$out" ]] && out="no answer in ${AB_SHOT_TIMEOUT_S}s"
  echo "FAIL $kind $path: ${out//$'\n'/ }" >&2
  return 1
}

# browser_daemons SESSION: pids of agent-browser daemons for SESSION or SESSION-<suffix> (the
# journeys' -used and -pair-dialog sessions). Matched on AGENT_BROWSER_SESSION in the daemon's
# environment, not on its socket: `agent-browser close` run under another AGENT_BROWSER_SOCKET_DIR
# prints "Browser closed" and exits 0 while the daemon and its Chrome keep running.
browser_daemons() {
  local session="${1:?browser_daemons SESSION}" pid comm env
  while read -r pid comm; do
    # The daemon binary only: Chrome's helpers live under ~/.agent-browser/browsers/ and inherit
    # the daemon's environment.
    [[ "${comm##*/}" == agent-browser* ]] || continue
    if [[ -r "/proc/$pid/environ" ]]; then
      env=" $(tr '\0' ' ' <"/proc/$pid/environ") "
    else
      env=" $(ps -E -ww -o command= -p "$pid" 2>/dev/null) "
    fi
    [[ "$env" == *" AGENT_BROWSER_DAEMON=1 "* ]] || continue
    [[ "$env" == *" AGENT_BROWSER_SESSION=$session "* || "$env" == *" AGENT_BROWSER_SESSION=$session-"* ]] &&
      echo "$pid"
  done < <(ps -ax -o pid=,comm= 2>/dev/null)
}

# kill_tree PID: SIGTERM PID and its descendants, SIGKILL whatever is left after 3 s.
kill_tree() {
  local pids=("$1") i=0 child p
  while ((i < ${#pids[@]})); do
    for child in $(pgrep -P "${pids[i]}" 2>/dev/null); do pids+=("$child"); done
    i=$((i + 1))
  done
  kill -TERM "${pids[@]}" 2>/dev/null || true
  for _ in $(seq 1 12); do
    for p in "${pids[@]}"; do kill -0 "$p" 2>/dev/null && break 2; done
    return 0
  done
  kill -KILL "${pids[@]}" 2>/dev/null || true
}

# close_browsers SESSION: close SESSION and its suffixed sessions, then kill any daemon that
# outlived the close. Returns 1 if one is still alive after that.
close_browsers() {
  local session="${1:?close_browsers SESSION}" s pid left
  for s in "$session" "$session-used" "$session-pair-dialog"; do
    AGENT_BROWSER_SESSION="$s" ab close >/dev/null 2>&1 || true
  done
  for _ in $(seq 1 12); do
    [[ -z "$(browser_daemons "$session")" ]] && return 0
    sleep 0.25
  done
  for pid in $(browser_daemons "$session"); do
    echo "cleanup: browser daemon $pid ($session) outlived close; killing it and its Chrome" >&2
    kill_tree "$pid"
  done
  left="$(browser_daemons "$session")"
  [[ -z "$left" ]] || { echo "cleanup: browser daemon still alive: $left" >&2; return 1; }
}

# sweep_orphan_browsers: close the browsers of earlier runs of this repo whose server group is
# gone (the run was killed before its cleanup ran). Runs of other checkouts are left alone.
sweep_orphan_browsers() {
  local pid env session stamp state pgid
  while read -r pid _; do
    env=" $(ps -E -ww -o command= -p "$pid" 2>/dev/null) "
    [[ "$env" =~ \ AGENT_BROWSER_SESSION=verify-pi-canopy-([0-9]{8}-[0-9]{6}) ]] || continue
    stamp="${BASH_REMATCH[1]}"
    state="$REPO/.pi/verify-runs/$stamp/state.env"
    [[ -f "$state" ]] || continue
    pgid="$(sed -n "s/^PGID='\(.*\)'$/\1/p" "$state")"
    [[ -n "$pgid" ]] && kill -0 -- -"$pgid" 2>/dev/null && continue
    session="verify-pi-canopy-$stamp"
    echo "launch: closing orphaned browser of run $stamp (its server is gone)" >&2
    close_browsers "$session" >/dev/null || true
  done < <(ps -ax -o pid=,comm= 2>/dev/null | awk '{ n = split($2, p, "/") } p[n] ~ /^agent-browser/')
  return 0
}

load() {
  local run="${1:?RUN_DIR required}"
  [[ -f "$run/state.env" ]] || die "no $run/state.env; was this run launched by driver.sh?"
  # shellcheck disable=SC1091
  source "$run/state.env"
  export AGENT_BROWSER_SESSION="$BROWSER_SESSION"
}

free_port() {
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

pair_url() {
  # The newest "pair a device" line in the pino JSON log.
  grep '"msg":"pair a device"' "$1/server.log" | tail -1 |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write(JSON.parse(s).pairUrl)})'
}

cmd_launch() {
  command -v just >/dev/null || die "just is not installed"
  command -v agent-browser >/dev/null || die "agent-browser is not installed"
  sweep_orphan_browsers
  local stamp run home port
  stamp="$(date +%Y%m%d-%H%M%S)"
  run="$REPO/.pi/verify-runs/$stamp"
  mkdir -p "$run"
  home="$(mktemp -d "${TMPDIR:-/tmp}/pi-canopy-verify-home.XXXXXX")"
  port="$(free_port)"

  # The throwaway HOME's pi settings pick the offline faux model (see main-faux.ts).
  mkdir -p "$home/.pi/agent"
  printf '{ "defaultProvider": "faux", "defaultModel": "faux-1" }\n' >"$home/.pi/agent/settings.json"

  # Own process group (set -m), so cleanup can stop just, pnpm, tsx and node together.
  set -m
  (cd "$REPO" && HOME="$home" PI_CANOPY_PORT="$port" exec just start-faux) >"$run/server.log" 2>&1 &
  local pid=$!
  set +m

  cat >"$run/state.env" <<EOF
RUN_DIR='$run'
SCRATCH_HOME='$home'
PORT='$port'
ORIGIN='http://127.0.0.1:$port'
PGID='$pid'
BROWSER_SESSION='verify-pi-canopy-$stamp'
EOF

  # The caller only learns $run on success, so a failed launch must stop its own server group
  # and remove the scratch HOME before exiting.
  launch_failed() {
    cmd_cleanup "$run" >/dev/null 2>&1 || true
    die "$1; log: $run/server.log"
  }
  local deadline=$((SECONDS + READY_TIMEOUT_S))
  until grep -q '"msg":"pair a device"' "$run/server.log" 2>/dev/null; do
    if ! kill -0 "$pid" 2>/dev/null; then
      tail -20 "$run/server.log" >&2
      launch_failed "server exited before it was ready"
    fi
    ((SECONDS < deadline)) || launch_failed "not ready after ${READY_TIMEOUT_S}s"
    sleep 0.5
  done
  echo "$run"
}

cmd_doctor() {
  load "$1"
  local ok=1
  check() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; ok=0; fi; }
  check "process group $PGID alive" "kill -0 -- -$PGID 2>/dev/null"
  local listener
  listener="$(lsof -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true)"
  check "port $PORT listener belongs to our process group" \
    "[[ -n '$listener' && \"\$(ps -o pgid= -p '$listener' | tr -d ' ')\" == '$PGID' ]]"
  check "server HOME is the throwaway $SCRATCH_HOME" "[[ '$SCRATCH_HOME' != \"\$HOME\" && -d '$SCRATCH_HOME' ]]"
  check "/healthz answers ok" "curl -fsS '$ORIGIN/healthz' | grep -q '\"ok\":true'"
  check "/pair serves the built web app (not the 503 page)" \
    "curl -fsS '$ORIGIN/pair' | grep -q '<div id=\"root\"'"
  check "/api without a session is 401" \
    "[[ \"\$(curl -s -o /dev/null -w '%{http_code}' '$ORIGIN/api/threads')\" == 401 ]]"
  check "faux provider banner in the log" "grep -q 'faux provider only' '$RUN_DIR/server.log'"
  ((ok)) && echo "doctor: ok" || { echo "doctor: FAIL"; return 1; }
}

cmd_pair() {
  load "$1"
  local url
  url="$(pair_url "$RUN_DIR")"
  [[ "$url" == "$ORIGIN/pair#ott="* ]] || die "unexpected pair link: $url"
  ab open "$url" >/dev/null
  ab set viewport 1280 900 >/dev/null
}

cmd_shot() {
  load "$1"
  local path="$RUN_DIR/${2:?NAME required}.png"
  mkdir -p "$(dirname "$path")"
  ab_shot "$path" || return 1
  echo "$path"
}

cmd_cleanup() {
  load "$1"
  local browser_ok=1
  close_browsers "$BROWSER_SESSION" || browser_ok=0
  if kill -0 -- -"$PGID" 2>/dev/null; then
    kill -TERM -- -"$PGID" 2>/dev/null || true
    for _ in $(seq 1 40); do kill -0 -- -"$PGID" 2>/dev/null || break; sleep 0.25; done
    kill -0 -- -"$PGID" 2>/dev/null && kill -KILL -- -"$PGID" 2>/dev/null || true
  fi
  # Scratch only. RUN_DIR (screenshots, results, server.log) stays.
  [[ "$SCRATCH_HOME" == "${TMPDIR:-/tmp}"*/pi-canopy-verify-home.* ]] && rm -rf "$SCRATCH_HOME"
  if [[ -n "${SCRATCH_REPO:-}" && "$SCRATCH_REPO" == "${TMPDIR:-/tmp}"*/pi-canopy-verify-repo.* ]]; then
    rm -rf "$SCRATCH_REPO"
  fi
  if lsof -t -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "cleanup: port $PORT still has a listener" >&2
    return 1
  fi
  ((browser_ok)) || return 1
  echo "cleanup: done; evidence kept in $RUN_DIR"
}

main() {
  set -euo pipefail
  local sub="${1:-}"
  shift || true
  case "$sub" in
    launch) cmd_launch "$@" ;;
    doctor) cmd_doctor "$@" ;;
    pair) cmd_pair "$@" ;;
    shot) cmd_shot "$@" ;;
    cleanup) cmd_cleanup "$@" ;;
    *) die "usage: driver.sh launch | doctor RUN_DIR | pair RUN_DIR | shot RUN_DIR NAME | cleanup RUN_DIR" ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
