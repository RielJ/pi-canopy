#!/usr/bin/env bash
# `just server`: the server under `bun --watch`, which reloads it on code edits. On a restart
# request (POST /api/server/restart) the server exits 75, `bun --watch` passes that on, and
# scripts/relaunch.sh starts it again.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd -P)"
cd "$here/../packages/server"
exec "$here/relaunch.sh" bun --watch --no-clear-screen src/app/main.ts
