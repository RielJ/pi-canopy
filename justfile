# pi-canopy tasks. Run `just` to list them.

set shell := ["bash", "-uc"]

# List recipes.
default:
    @just --list --unsorted

# Install dependencies from the lockfile.
install:
    npm ci

# Server (watch mode) and web dev server together. Ctrl-C stops both.
[parallel]
dev: server web

# Server only, in watch mode, on 127.0.0.1:7420. Prints a pairing link at startup.
server:
    npm run dev -w @pi-canopy/server

# Web dev server only, on 127.0.0.1:5173. Needs `just server` for live data.
web:
    npm run dev -w @pi-canopy/web

# Web app against mock API handlers (msw). No server needed.
mock:
    VITE_MSW=1 npm run dev -w @pi-canopy/web

# Typecheck, lint, format check and tests: the gate every slice commit passes.
check: typecheck lint fmt-check test

typecheck:
    npm run typecheck

lint:
    npm run lint

fmt:
    npm run fmt

fmt-check:
    npm run fmt:check

# All tests, or one path: `just test packages/web`.
test *args:
    npx vitest run {{args}}

# Production build of the web app.
build:
    npm run build -w @pi-canopy/web
