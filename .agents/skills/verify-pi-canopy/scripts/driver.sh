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
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
READY_TIMEOUT_S="${READY_TIMEOUT_S:-120}"

die() { echo "driver: $*" >&2; exit 1; }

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

  local deadline=$((SECONDS + READY_TIMEOUT_S))
  until grep -q '"msg":"pair a device"' "$run/server.log" 2>/dev/null; do
    if ! kill -0 "$pid" 2>/dev/null; then
      tail -20 "$run/server.log" >&2
      die "server exited before it was ready; log: $run/server.log"
    fi
    ((SECONDS < deadline)) || die "not ready after ${READY_TIMEOUT_S}s; log: $run/server.log"
    sleep 0.5
  done
  echo "$run"
}

cmd_doctor() {
  load "$1"
  local ok=1 check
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
  agent-browser open "$url" >/dev/null
  agent-browser set viewport 1280 900 >/dev/null
}

cmd_shot() {
  load "$1"
  agent-browser screenshot "$RUN_DIR/${2:?NAME required}.png" >/dev/null
  echo "$RUN_DIR/$2.png"
}

cmd_cleanup() {
  load "$1"
  agent-browser close >/dev/null 2>&1 || true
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
  echo "cleanup: done; evidence kept in $RUN_DIR"
}

sub="${1:-}"
shift || true
case "$sub" in
  launch) cmd_launch "$@" ;;
  doctor) cmd_doctor "$@" ;;
  pair) cmd_pair "$@" ;;
  shot) cmd_shot "$@" ;;
  cleanup) cmd_cleanup "$@" ;;
  *) die "usage: driver.sh launch | doctor RUN_DIR | pair RUN_DIR | shot RUN_DIR NAME | cleanup RUN_DIR" ;;
esac
