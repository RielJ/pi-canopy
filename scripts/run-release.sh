#!/usr/bin/env bash
# `just canopy`: run the current release (`just release`) under scripts/relaunch.sh, with
# NODE_ENV=production against the real data dir.
#
# Each start resolves <root>/current again, so the restart after `just release` (exit 75) comes
# back on the new release. The supervising loop never runs from a release directory, so removing
# an old release cannot pull files out from under it, and edits to the working tree never reach
# the running server.
#
# <root> is $PI_CANOPY_DATA_DIR, or ~/.local/share/pi-canopy. The port is the server's default
# (7420, or config.json `port`, or $PI_CANOPY_PORT).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
root="${PI_CANOPY_DATA_DIR:-$HOME/.local/share/pi-canopy}"

if [ ! -d "$root/current/" ]; then
  echo "pi-canopy: no release at $root/current. Run \`just release\` first." >&2
  exit 1
fi
# A release from before the switch to packages/core has this script without that path. Its core, if
# it has one, is unfinished. scripts/release.sh makes the same check on a commit.
if ! grep -q 'packages/core' "$root/current/scripts/run-release.sh" 2>/dev/null; then
  echo "pi-canopy: the release at $root/current is from before the switch to packages/core and" >&2
  echo "pi-canopy: cannot run. Run \`just release\` first, then \`just canopy\`." >&2
  exit 1
fi

# One start: resolve `current`, print which release it is, run its server in the foreground.
# Passed to relaunch.sh as a string so later edits to this file cannot change it.
# shellcheck disable=SC2016 # expanded by the inner bash, not here
start_once='
release="$(cd "$1/current" && pwd -P)" || { echo "pi-canopy: $1/current is gone" >&2; exit 1; }
sha="$(sed -n "s/^sha=//p" "$release/RELEASE" 2>/dev/null)"
echo "pi-canopy: starting release ${release##*/} (sha ${sha:-unknown})" >&2
cd "$release/packages/core" && exec bun src/app/main.ts
'

cd "$root"
export NODE_ENV=production
# The repo this script lives in: the ⋯ menu's update runs its scripts/release.sh (a release has
# no .git, so its own copy could not build).
PI_CANOPY_REPO="$(cd "$here/.." && pwd -P)"
export PI_CANOPY_REPO
exec "$here/relaunch.sh" bash -c "$start_once" start-once "$root"
