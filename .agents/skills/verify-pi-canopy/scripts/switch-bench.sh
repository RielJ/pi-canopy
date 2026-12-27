#!/usr/bin/env bash
# How long a phone waits when it switches between sessions, agents and shells.
#
#   switch-bench.sh [--runs N] [--cache cold|warm] [--settle MS] [--trace] [--frames] [--profile] [--debugger]
#
# Launches its own instance (production build, scripted model, throwaway HOME), fills it with long
# saved sessions, one tree and one shell, and taps through them in a 390x844 touch browser with a
# slow network and a 4x slower CPU. switch-bench.ts says what each number means. Cleans up at exit.
# Results: RUN_DIR/switch-bench.json. Run it through request_test: it drives a browser.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=driver.sh
source "$HERE/driver.sh"

RUN="$("$HERE/driver.sh" launch)" || exit 1
trap '"$HERE/driver.sh" cleanup "$RUN"' EXIT
trap 'exit 130' INT TERM
load "$RUN"

SCRATCH_REPO="$(cd "$(mktemp -d "$SCRATCH_HOME/verify-repo.XXXXXX")" && pwd -P)"
(
  cd "$SCRATCH_REPO" && git init -q -b main && echo "# bench" >README.md && git add -A &&
    git -c user.name=verify -c user.email=verify@example.com commit -qm init
) || exit 1

"$HERE/driver.sh" pair "$RUN" || exit 1
CDP="$(ab get cdp-url)" || exit 1
BENCH_HOME="$SCRATCH_HOME" with_timeout "${BENCH_TIMEOUT_S:-900}" \
  bun "$HERE/switch-bench.ts" "$CDP" "$ORIGIN" "$SCRATCH_REPO" "$RUN/switch-bench.json" "$@"
