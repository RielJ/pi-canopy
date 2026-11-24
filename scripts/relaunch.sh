#!/usr/bin/env bash
# Runs "$@" with PI_CANOPY_SUPERVISED=1, and runs it again each time it exits with 75
# (RESTART_EXIT_CODE in packages/shared/src/features/installs/install.ts: POST /api/server/restart).
# Any other exit code, Ctrl-C included, ends the loop with that code. Used by `just start`.
set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/relaunch.sh <command> [args...]" >&2
  exit 2
fi

export PI_CANOPY_SUPERVISED=1
while true; do
  "$@"
  code=$?
  if [ "$code" -ne 75 ]; then
    exit "$code"
  fi
  echo "pi-canopy: restart requested (exit 75), starting the server again" >&2
done
