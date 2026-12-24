# pi-canopy tasks. Run `just` to list them.

set shell := ["bash", "-uc"]

# Recipes that run the working tree (server, dev, web, start) use their own data dir and port, so
# they never share the released server's `~/.local/share/pi-canopy` and 7420 (`just canopy`). An
# env var you set yourself still wins. PI_CANOPY_DEV_COOKIES gives them their own session cookie:
# browsers share cookies between the ports of 127.0.0.1, so signing in to one signed out the other.
dev_data_dir := env_var_or_default("PI_CANOPY_DATA_DIR", justfile_directory() / ".pi" / "dev-data")
dev_port := env_var_or_default("PI_CANOPY_PORT", "7421")
dev_env := "PI_CANOPY_DATA_DIR='" + dev_data_dir + "' PI_CANOPY_PORT='" + dev_port + "' PI_CANOPY_DEV_COOKIES=1"

# List recipes.
default:
    @just --list --unsorted

# Install dependencies from the lockfile.
install:
    bun install --frozen-lockfile

# Server (watch mode) and web dev server together. Ctrl-C stops both.
[parallel]
dev: server web

# Server only, in watch mode, on 127.0.0.1:7421 against .pi/dev-data. Prints a pairing link at
# startup. Reruns on code edits and on a restart request from the app (scripts/watch-server.sh).
server:
    {{dev_env}} scripts/watch-server.sh

# Web dev server only, on 127.0.0.1:7422, proxying to the dev server on 7421. Needs `just server`
# for live data.
web:
    PI_CANOPY_PORT='{{dev_port}}' bun run --cwd packages/web dev

# Web app against mock API handlers (msw). No server needed.
mock:
    VITE_MSW=1 bun run --cwd packages/web dev

# Static public demo: the mock app built with base `/demo/` into packages/web/dist-demo/demo. No server.
demo-build:
    rm -rf packages/web/dist-demo
    cd packages/web && VITE_MSW=1 bun --bun vite build --mode demo --outDir dist-demo/demo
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
    bun run typecheck

lint:
    bun run lint

fmt:
    bun run fmt

fmt-check:
    bun run fmt:check

# Warn about feature folders with more than 15 non-test files at their top level (AGENTS.md).
folder-size:
    bun run folder-size

# Fail on any index.ts(x) under packages/*/src: no barrel files (AGENTS.md).
no-barrels:
    bun run no-barrels

# Fail on any *.test.ts(x) outside a __tests__/ folder in core, web, shared and host (AGENTS.md).
tests-location:
    bun run tests-location

# Fail when core imports pi-durable (MG-2), or pi internals outside
# features/harness/pi, features/terminal and app (AR-1).
core-boundaries:
    bun run core-boundaries

# All tests, or one path: `just test packages/web`. Skips the timing budgets (`just bench`).
test *args:
    bun --bun vitest run {{args}}

# A slice commit's tests: those whose imports changed since their last run, plus those that read
# files they don't import. The full suite after a lockfile, tsconfig or config change, or in a
# checkout that never ran it (scripts/test-affected.ts).
test-affected:
    bun scripts/test-affected.ts

# Timing budgets only (`*.bench.test.ts(x)`: 500-node layout), one file at a time.
# Not part of `check`: machine load must not fail the gate.
bench:
    bun run bench

# Production build of the web app.
build:
    bun run --cwd packages/web build

# Build the web app, then run the server once (no watch) on 127.0.0.1:7421 against .pi/dev-data
# (the released server is `just canopy`). It serves the web
# app and prints a pairing link that opens on the same origin. NODE_ENV=production: the menu chip
# says prod, and better-auth rate-limits its own /api/auth routes. A restart request from the app
# (exit code 75) starts the server again, a crash is retried with backoff, and Ctrl-C stops
# (scripts/relaunch.sh).
start: build
    cd packages/core && {{dev_env}} NODE_ENV=production exec ../../scripts/relaunch.sh bun src/app/main.ts

# Build a release of <ref> (a commit, default main) into ~/.local/share/pi-canopy/releases, point
# `current` at it, and tell a running `just canopy` server to restart onto it (scripts/release.sh).
# Rollback: `just release <older-sha>`, back to the switch to packages/core at most.
release ref="main":
    scripts/release.sh '{{ref}}'

# Run the current release on 127.0.0.1:7420 against ~/.local/share/pi-canopy, relaunching on a
# restart request (scripts/run-release.sh). This is the copy to use day to day; the recipes above
# run the working tree.
canopy:
    scripts/run-release.sh

# `bun canopy` for the dev server's data instead of the released one's: `just dev-canopy pin`,
# `just dev-canopy pair`. Each copy has its own PIN and devices. The sign-in screen names this
# recipe (DEV_CANOPY_COMMAND in features/auth/create-auth.ts).
[positional-arguments]
dev-canopy *args:
    @{{dev_env}} bun canopy "$@"

# Talk to the running server from a terminal or a pi agent session: `just cli trees`,
# `just cli nodes <tree>`, `just cli read <node>`, `just cli send <node> "<text>" [--wait]`.
# No login; see scripts/canopy-cli.sh. From another directory: `just -f <repo>/justfile cli …`.
[positional-arguments]
cli *args:
    @scripts/canopy-cli.sh "$@"

# `just start` with a scripted model on real pi hosts: offline, no credentials. For verification
# only. Refuses your real HOME; set HOME to a throwaway directory, and the entry installs the
# scripted model in its ~/.pi/agent (see .agents/skills/verify-pi-canopy).
start-faux: build
    cd packages/core && exec ../../scripts/relaunch.sh bun src/app/main-faux.ts

# Once, at the switch to core: copy the old server's projects, settings and tasks into core's
# canopy.sqlite. `--dry-run` prints the counts and writes nothing. Options: see
# scripts/import-old-data/import-old-data.ts.
[positional-arguments]
import-old-data *args:
    @bun scripts/import-old-data/import-old-data.ts "$@"
