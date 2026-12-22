# pi-canopy tasks. Run `just` to list them.

set shell := ["bash", "-uc"]

# Recipes that run the working tree (server, dev, web, start) use their own data dir and port, so
# they never share the released server's `~/.local/share/pi-canopy` and 7420 (`just canopy`). An
# env var you set yourself still wins.
dev_data_dir := env_var_or_default("PI_CANOPY_DATA_DIR", justfile_directory() / ".pi" / "dev-data")
dev_port := env_var_or_default("PI_CANOPY_PORT", "7421")
dev_env := "PI_CANOPY_DATA_DIR='" + dev_data_dir + "' PI_CANOPY_PORT='" + dev_port + "'"

# List recipes.
default:
    @just --list --unsorted

# Install dependencies from the lockfile and report the shared pi-check runtime that the server uses.
install:
    pnpm install --frozen-lockfile
    pnpm --filter @pi-canopy/server check-pi-check

# Server (watch mode) and web dev server together. Ctrl-C stops both.
[parallel]
dev: server web

# Server only, in watch mode, on 127.0.0.1:7421 against .pi/dev-data. Prints a pairing link at
# startup. Reruns on code edits and on a restart request from the app (scripts/watch-server.sh).
server:
    {{dev_env}} scripts/watch-server.sh

# Web dev server only, on 127.0.0.1:5173, proxying to the dev server on 7421. Needs `just server`
# for live data.
web:
    PI_CANOPY_PORT='{{dev_port}}' pnpm --filter @pi-canopy/web dev

# Web app against mock API handlers (msw). No server needed.
mock:
    VITE_MSW=1 pnpm --filter @pi-canopy/web dev

# Static public demo: the mock app built with base `/demo/` into packages/web/dist-demo/demo. No server.
demo-build:
    rm -rf packages/web/dist-demo
    cd packages/web && VITE_MSW=1 pnpm exec vite build --mode demo --outDir dist-demo/demo
    cp packages/web/demo/vercel.json packages/web/dist-demo/vercel.json

# Build the demo and deploy it to Vercel project pi-canopy-demo. The docs site (repo
# pi-canopy-docs) serves it at canopy.rielj.xyz/demo by proxying /demo/* to this project.
demo-deploy: demo-build
    cd packages/web/dist-demo && vercel link --yes --project pi-canopy-demo && vercel deploy --prod --yes

# folder-size only warns (exit 0).
# Static checks only: typecheck, lint, format check, no-barrels. No tests (`just test`).
check: typecheck lint fmt-check no-barrels tests-location core-boundaries folder-size

# The full gate: `check`, then all tests. Runs once per merge batch; slices use `test-affected`.
ci: check test

typecheck:
    pnpm run typecheck

lint:
    pnpm run lint

fmt:
    pnpm run fmt

fmt-check:
    pnpm run fmt:check

# Warn about feature folders with more than 15 non-test files at their top level (AGENTS.md).
folder-size:
    pnpm run folder-size

# Fail on any index.ts(x) under packages/*/src: no barrel files (AGENTS.md).
no-barrels:
    pnpm run no-barrels

# Fail on any *.test.ts(x) outside a __tests__/ folder in core, web, shared and host (AGENTS.md).
tests-location:
    pnpm run tests-location

# Fail when core imports pi-durable or the server package (MG-2), or pi internals outside
# features/harness/pi, features/terminal and app (AR-1).
core-boundaries:
    pnpm run core-boundaries

# All tests, or one path: `just test packages/web`. Skips the timing budgets (`just bench`).
test *args:
    pnpm exec vitest run {{args}}

# A slice commit's tests: those whose imports changed since their last run, plus those that read
# files they don't import. The full suite after a lockfile, tsconfig or config change, or in a
# checkout that never ran it (scripts/test-affected.ts).
test-affected:
    node scripts/test-affected.ts

# Timing budgets only (`*.bench.test.ts(x)`: AC-9 sync, 500-node layout, F20 projection startup),
# one file at a time. Not part of `check`: machine load must not fail the gate.
bench:
    pnpm run bench

# Production build of the web app.
build:
    pnpm --filter @pi-canopy/web build

# Build the web app, then run the server once (no watch) on 127.0.0.1:7421 against .pi/dev-data
# (the released server is `just canopy`). It serves the web
# app and prints a pairing link that opens on the same origin. NODE_ENV=production: the menu chip
# says prod, and better-auth rate-limits its own /api/auth routes. A restart request from the app
# (exit code 75) starts the server again, a crash is retried with backoff, and Ctrl-C stops
# (scripts/relaunch.sh). `--dir`, not
# `--filter`: a filtered (recursive) run turns every failing exit code into 1.
start: build
    {{dev_env}} NODE_ENV=production scripts/relaunch.sh pnpm --dir packages/server start

# Build a release of <ref> (a commit, default main) into ~/.local/share/pi-canopy/releases, point
# `current` at it, and tell a running `just canopy` server to restart onto it once its tool calls
# finish (scripts/release.sh). Rollback: `just release <older-sha>`.
release ref="main":
    scripts/release.sh '{{ref}}'

# Run the current release on 127.0.0.1:7420 against ~/.local/share/pi-canopy, relaunching on a
# restart request (scripts/run-release.sh). This is the copy to use day to day; the recipes above
# run the working tree.
canopy:
    scripts/run-release.sh

# Talk to the running server from a terminal or a pi agent session: `just cli trees`,
# `just cli nodes <tree>`, `just cli read <node>`, `just cli send <node> "<text>" [--wait]`.
# No login; see scripts/canopy-cli.sh. From another directory: `just -f <repo>/justfile cli …`.
[positional-arguments]
cli *args:
    @scripts/canopy-cli.sh "$@"

# `just start` with pi-ai's faux provider as the only model provider: offline, no credentials.
# For verification only. Refuses your real HOME; set HOME to a throwaway directory whose
# ~/.pi/agent/settings.json names faux / faux-1 (see .agents/skills/verify-pi-canopy).
start-faux: build
    cd packages/server && exec ../../scripts/relaunch.sh node --import tsx src/app/main-faux.ts

# Once, at the switch to core: copy the old server's projects, settings and tasks into core's
# canopy.sqlite. `--dry-run` prints the counts and writes nothing. Options: see
# scripts/import-old-data/import-old-data.ts.
[positional-arguments]
import-old-data *args:
    @packages/core/node_modules/.bin/tsx --tsconfig scripts/import-old-data/tsconfig.json scripts/import-old-data/import-old-data.ts "$@"
