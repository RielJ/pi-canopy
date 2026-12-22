#!/usr/bin/env bash
# `just release [ref]`: build a pi-canopy release from a commit and make it current.
#
#   1. Export <ref> (default main) with `git archive` into
#      <root>/releases/<shortsha>-<YYYYMMDDHHMM>, so uncommitted files never ship.
#   2. bun install --frozen-lockfile, build the web app, typecheck. On failure: delete the
#      half-built release, leave `current` alone, exit non-zero.
#   3. Write RELEASE (sha=, ref=, built= lines).
#   4. Point <root>/current at it with an atomic rename.
#   5. Keep the newest 3 releases, plus `current` and any release a running process uses.
#   6. Send SIGUSR2 to the server named in <root>/server.json, if it is alive. It pauses its
#      runs, restarts onto the new release and resumes them.
#
# <root> is $PI_CANOPY_DATA_DIR, or ~/.local/share/pi-canopy: the server's data dir.
set -euo pipefail

KEEP=3
ref="${1:-main}"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
root="${PI_CANOPY_DATA_DIR:-$HOME/.local/share/pi-canopy}"
releases="$root/releases"

say() { echo "release: $*" >&2; }

sha="$(git -C "$repo" rev-parse --verify --quiet "$ref^{commit}")" || {
  say "unknown ref: $ref"
  exit 2
}
short="$(git -C "$repo" rev-parse --short=7 "$sha")"
if ! git -C "$repo" cat-file -e "$sha:bun.lock" 2>/dev/null; then
  say "$ref ($short) is from before the move to Bun. Check it out and run its own scripts/release.sh"
  exit 2
fi
# The commit's own run-release.sh names the package it runs. Before the switch that was
# packages/server, which kept its data in other files.
if ! git -C "$repo" show "$sha:scripts/run-release.sh" 2>/dev/null | grep 'packages/core' >/dev/null; then
  say "$ref ($short) is from before the switch to packages/core. It cannot read the data that"
  say "core writes, so it is not built. Release a newer commit; current is unchanged."
  exit 2
fi
name="$short-$(date +%Y%m%d%H%M)"
# Two releases in the same minute: add seconds rather than reuse a directory.
[ -e "$releases/$name" ] && name="$short-$(date +%Y%m%d%H%M%S)"
dir="$releases/$name"

mkdir -p "$releases"
# lsof reports resolved paths (macOS /tmp is /private/tmp), so resolve ours too.
releases="$(cd "$releases" && pwd -P)"
dir="$releases/$name"
mkdir "$dir"
built=0
cleanup() {
  if [ "$built" -eq 0 ]; then
    say "failed: removing $dir; current is unchanged"
    rm -rf "$dir"
  fi
}
trap cleanup EXIT

say "building $ref ($short) in $dir"
git -C "$repo" archive --format=tar "$sha" | tar -x -C "$dir"
(
  cd "$dir"
  bun install --frozen-lockfile
  bun run --cwd packages/web build
  bun run typecheck
)
printf 'sha=%s\nref=%s\nbuilt=%s\n' "$sha" "$ref" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$dir/RELEASE"

# Atomic swap: a new symlink under a temp name, renamed over `current`. GNU mv needs -T and BSD
# (macOS) mv needs -h, or either would move the link into the directory `current` points at.
tmp_link="$root/.current.$$"
ln -sfn "releases/$name" "$tmp_link"
if mv --version >/dev/null 2>&1; then
  mv -T "$tmp_link" "$root/current"
else
  mv -h -f "$tmp_link" "$root/current"
fi
built=1
say "current -> releases/$name"

# Release directories that a running process has as its working directory (the server runs in
# <release>/packages/core, or packages/server before the switch). Covers servers that predate
# server.json. Empty without lsof.
in_use() {
  command -v lsof >/dev/null 2>&1 || return 0
  lsof -d cwd -Fn 2>/dev/null | sed -n "s|^n$releases/\([^/]*\).*|\1|p" | sort -u
}

if command -v lsof >/dev/null 2>&1; then
  current_target="$(basename "$(readlink "$root/current")")"
  busy="$(in_use)"
  # Newest first by the timestamp after the sha (a seconds-suffixed name sorts as minutes + SS).
  kept=0
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    if [ "$kept" -lt "$KEEP" ]; then
      kept=$((kept + 1))
      continue
    fi
    if [ "$old" = "$current_target" ] || grep -qxF "$old" <<<"$busy"; then
      say "keeping $old (in use)"
      continue
    fi
    say "removing old release $old"
    rm -rf "${releases:?}/$old"
  done < <(
    for path in "$releases"/*-*; do
      base="${path##*/}"
      [[ $base =~ ^[0-9a-f]+-([0-9]{12})([0-9]{2})?$ ]] || continue
      echo "${BASH_REMATCH[1]}${BASH_REMATCH[2]:-00} $base"
    done | sort -nr | cut -d' ' -f2
  )
else
  say "lsof not found: not removing old releases (cannot tell which one is running)"
fi

# The running server. server.json names it while it holds the data dir lock.
pid=""
if [ -f "$root/server.json" ] && [ -d "$root/server.lock" ]; then
  pid="$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$root/server.json")"
fi
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && ps -o command= -p "$pid" | grep -Eq 'node|bun'; then
  kill -USR2 "$pid"
  say "sent SIGUSR2 to the server (pid $pid). It restarts onto $name now."
  say "Runs pause and resume on their own. Reload the browser tab once it is back."
else
  old="$(in_use | grep -vxF "$name" | head -n 1 || true)"
  if [ -n "$old" ]; then
    say "a server from releases/$old is running without server.json (an older release)."
    say "It does not take SIGUSR2: stop it, then run \`just canopy\`."
  else
    say "no server is running. Start it with \`just canopy\`."
  fi
fi
