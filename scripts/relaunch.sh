#!/usr/bin/env bash
# Runs "$@" with PI_CANOPY_SUPERVISED=1 and keeps it running. Used by `just canopy` (through
# scripts/run-release.sh) and `just start`.
#
# - Exit 75 (RESTART_EXIT_CODE in packages/shared/src/features/installs/install.ts: POST
#   /api/server/restart, SIGUSR2 from `just release`): start again at once.
# - Exit 0, or 130/143 (killed by SIGINT/SIGTERM): a deliberate stop. End the loop with that code.
# - Exit 2: the server refused its configuration (packages/core/src/app/main-faux.ts). The next run
#   would refuse it too: end the loop with that code.
# - Ctrl-C, SIGTERM or SIGHUP (terminal closed) reaching this loop: end it once the command exits,
#   whatever its code. The server exits 0 on a clean Ctrl-C but 1 when its 10 s close times out,
#   so the code alone cannot tell a stop from a crash.
# - Any other exit is a failure: wait PI_CANOPY_RETRY_DELAY s (default 1), doubled per retry and
#   capped at 30, then start again. A restart whose close timed out lands here too (exit 1).
#   After PI_CANOPY_RETRY_MAX (default 5) failed retries in a row, end the loop with the last
#   code. A run that lasted PI_CANOPY_RETRY_RESET_AFTER s (default 60) or more resets the count,
#   so a crash after hours of uptime always gets its retries.
set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/relaunch.sh <command> [args...]" >&2
  exit 2
fi

base_delay="${PI_CANOPY_RETRY_DELAY:-1}"
max_retries="${PI_CANOPY_RETRY_MAX:-5}"
reset_after="${PI_CANOPY_RETRY_RESET_AFTER:-60}"

# Bash runs the trap after the foreground command exits; the terminal sends the same signal to the
# command, which shuts down on its own.
stop=""
trap 'stop=INT' INT
trap 'stop=TERM' TERM
trap 'stop=HUP' HUP

export PI_CANOPY_SUPERVISED=1
failures=0
while true; do
  started=$SECONDS
  "$@"
  code=$?
  if [ -n "$stop" ]; then
    echo "pi-canopy: stopped (SIG$stop)" >&2
    exit "$code"
  fi
  case "$code" in
    75)
      failures=0
      echo "pi-canopy: restart requested (exit 75), starting the server again" >&2
      continue
      ;;
    0 | 130 | 143) exit "$code" ;;
    2)
      echo "pi-canopy: configuration refused (exit 2), not starting again" >&2
      exit "$code"
      ;;
  esac
  if [ $((SECONDS - started)) -ge "$reset_after" ]; then failures=0; fi
  failures=$((failures + 1))
  if [ "$failures" -gt "$max_retries" ]; then
    echo "pi-canopy: failed $failures times in a row, giving up (exit $code)" >&2
    exit "$code"
  fi
  delay=$((base_delay << (failures - 1)))
  if [ "$delay" -gt 30 ]; then delay=30; fi
  echo "pi-canopy: exited with $code, starting again in ${delay}s (retry $failures of $max_retries)" >&2
  sleep "$delay"
  if [ -n "$stop" ]; then
    echo "pi-canopy: stopped (SIG$stop)" >&2
    exit "$code"
  fi
done
