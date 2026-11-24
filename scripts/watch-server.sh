#!/usr/bin/env bash
# `just server`: the server under `tsx watch`, which reruns it on code edits and on a restart
# request (POST /api/server/restart). `tsx watch` does not exit when the server exits (it waits for
# a file change, whatever the exit code), so exit code 75 cannot drive a relaunch loop here.
# Instead tsx also watches a temp file, named to the server in PI_CANOPY_RESTART_FILE; the server
# writes it right before it exits 75 (packages/server/src/features/restart/restart-file.ts), and
# tsx reruns the server. Ctrl-C stops tsx and removes the file.
set -euo pipefail

restart_file="$(mktemp "${TMPDIR:-/tmp}/pi-canopy-restart.XXXXXX")"
trap 'rm -f "$restart_file"' EXIT

cd "$(dirname "$0")/../packages/server"
PI_CANOPY_SUPERVISED=1 PI_CANOPY_RESTART_FILE="$restart_file" \
  pnpm exec tsx watch --include "$restart_file" src/app/main.ts
