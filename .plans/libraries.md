# Library choices

Rule (AGENTS.md): use a proven, widely used library when one fits. Weekly downloads are from `api.npmjs.org/downloads/point/last-week`. Versions and modified dates are from `npm view`. All figures were checked on 2026-11-23.

Status: **installed** (in `package.json`), **pick** (install when its slice starts), **later** (a later milestone), or **rejected**.

## Server

| Need | Library | Version | Weekly | Status | Notes |
|---|---|---|---|---|---|
| HTTP | `hono` + `@hono/node-server` | 4.13 / 2.1 | 113.6M | installed | |
| Request validation | `@hono/zod-validator` | 0.9.1 | 8.6M | pick (M1.2) | Validates against the `@pi-canopy/shared` schemas |
| Auth | `better-auth` (kysely `node:sqlite`, `one-time-token` + `bearer` plugins) | 1.7.27 | 21.1M | installed | User asked for it if suitable. Per-device revocable cookie sessions and one-time pairing links; replaces the static token. `hono/bearer-auth` is no longer used. **Pinned exact:** `features/auth/owner.ts` calls the undocumented `$context.internalAdapter` (`findUserByEmail`, `createUser`, `createSession` with `overrideAll`), because no public route creates the owner or a session with sign-up and logins disabled, and the `one-time-token` plugin needs a session to mint a token. Re-check the lines cited in that file before any bump; `features/auth/auth.test.ts` fails if the behaviour moves |
| WebSocket | `ws` | 8.23 | 427M | installed | `@hono/node-ws` (2.1M) is the alternative if routing through Hono is cleaner |
| Logging | `pino` | 10.4 | n/a | installed | |
| File lock | `proper-lockfile` | 4.1.2 | n/a | installed | Same lock as the pi CLI |
| Atomic write | `write-file-atomic` | 8.0.0 | 143.8M | installed | Blob store; task #15 moves auth.json writes onto it too |
| Data/config dirs | `env-paths` | 4.0.0 | 146.8M | rejected | Spec fixes XDG-style paths (`~/.local/share`, `~/.config`) on every OS; `env-paths` uses `~/Library` on macOS |
| Process exec | `node:child_process` `execFile` | n/a | n/a | used (M1.4, M4) | M1.4 shipped on the built-in `execFile` (no shell, timeout and maxBuffer options), so `execa` was not added. Timeout, max buffer, env control, no shell by default. `tinyexec` (243.9M) is smaller with fewer guarantees |
| Git | plain `git` through `execFile` | n/a | n/a | pick (M1.4) | `simple-git` (15.2M) wraps the CLI but its raw/option API still needs our allowlist; m1-tools reports the final call |
| Glob | `picomatch` | 4.0.7 | 743.2M | pick (M1.4) | For `grep` glob filters |
| Path containment | `is-path-inside` | 4.0.0 | 90.4M | pick (M1.4) | Still needs `fs.realpath` first for symlinks |
| Shutdown | `close-with-grace` | 2.5.0 | 1.0M | installed | Fastify team; handles SIGINT/SIGTERM and uncaught errors with a delay |
| IDs | `crypto.randomUUID()` (built-in) | n/a | n/a | pick | Durable already uses uuidv7 internally; `nanoid` (398.9M) only if short ids are needed |
| Shell tokenizer | `shell-quote` | 1.12.0 | 100.4M | used (M4) | Splits build bash commands into words and operators for the `git push` guard. Types: `@types/shell-quote` 1.7.5 |
| Slugs | `@sindresorhus/slugify` | 4.0.1 | 6.2M | used (M4) | Worktree and branch names |
| ANSI strip | `strip-ansi` | 7.2.0 | 721.6M | pick (M1.5) | Only if the vendored filters don't already do it |
| Queue / retry | `p-queue`, `p-retry` | 10.0 / 9.0 | 58.7M / 78.2M | later (M4) | The build queue state itself is a Durable doc |
| Pairing QR | `qrcode` | 1.5.4 | 42.6M | later (M5) | `/pair` link for phones |
| Open browser | `open` | 11.0.4 | 238.5M | later | |
| Diff | `diff` | 9.0.0 | 203.1M | later (M4) | Diff view, if `git diff` output is not enough |
| Recall search | none | | | rejected | Vendored condensed-milk `recall.ts` does exact id/grep; `fuse.js`/`minisearch` are fuzzy, wrong semantics |
| Skill install staging | `skills` (vercel-labs) | 1.9.0 | 5.8M | installed (INST.0b) | `resolveSource` + `installSkills` stage a skill source into a temp folder before canopy moves it into `.pi/skills` (install spec FR-8). Run with `telemetry: false`. Package installs use pi's own `DefaultPackageManager`, no new dependency |

## Web

User decision (2026-11-23): React Query and shadcn/ui are required; zustand only where client state is actually needed. The agent picks the rest from this table. Router: TanStack Router (listed first in spec §6.8, typed params).

| Need | Library | Version | Weekly | Status | Notes |
|---|---|---|---|---|---|
| Router | `react-router` | 8.5.2 | 80.2M | pick (M1.8) | `@tanstack/react-router` (29.5M) has better typed params; pick one in M1.8 |
| Server state | `@tanstack/react-query` | 5.108 | 92.0M | pick (M1.8) | HTTP reads and mutations |
| Client state | `zustand` | 5.1.0 | 96.9M | pick (M1.8) | WS-fed thread and graph state |
| WS reconnect | `partysocket` | 1.3.0 | 5.1M | pick (M1.7/M1.9) | `reconnecting-websocket` (0.8M) has had no release since 2022 |
| UI kit | shadcn/ui | n/a | n/a | pick (M1.8) | Per spec §6.8 |
| Toasts | `sonner` | 2.0.8 | 61.9M | pick (M1.8) | shadcn's toast |
| Markdown | `streamdown` | 2.8.0 | 12.1M | pick (M1.9) | Vercel's drop-in `react-markdown` replacement built for streaming LLM output (unterminated blocks, GFM, Shiki). Fallback: `react-markdown` 10.1 (61.6M) + `remark-gfm` (76.9M) + `@shikijs/rehype` (1.4M) |
| Highlighting | `shiki` + `@streamdown/code` | 4.6.0 + 2.0.1 | 42.6M + 3.76M | pick (M1.9) | streamdown 2.8 highlights only through a `plugins.code` plugin; `@streamdown/code` is Vercel's official one (deps: `shiki` ^4.6.0 only; peer React 18/19). Loaded on the first closed fence; Shiki loads each grammar and theme on first use |
| Outline headings | `marked` | 18.2.1 | 138.2M | pick (M1.9) | `Lexer.lex` on finished assistant messages only (memoized per message), so `#` lines in code fences and setext headings come out right. Shared with streamdown 2.8.0, which depends on it: pinned to the same version so the package manager dedupes it (`pnpm why -r marked` shows one copy) and the bundle does not grow |
| Long transcript | `react-virtuoso` | 4.18 | 5.4M | pick (M1.9) | Built for chat: reverse scroll and stick-to-bottom. `@tanstack/react-virtual` (47.3M) is the headless alternative |
| Stick to bottom | `use-stick-to-bottom` | 1.1.6 | 7.0M | alternative | Used by shadcn's AI Elements; only if not using virtuoso |
| Autosize composer | `react-textarea-autosize` | 8.5.9 | 13.5M | pick (M1.9) | |
| Hotkeys | `react-hotkeys-hook` | 5.4.0 | 7.2M | pick (M1.9) | Esc to abort, M5 keyboard pass |
| Image drop / paste / picker | `react-dropzone` | 20.2.1 | 20.6M | pick (M1.9) | Drop zone, picker and paste: v20 handles `paste` on its root with the same accept checks, so the composer has no paste listener of its own |
| Image full-size view | shadcn `Dialog` | n/a | n/a | pick (M1.9) | No lightbox library needed |
| Dates | `date-fns` | 4.4.0 | 127.2M | pick (M1.8) | "last activity" labels; `Intl.RelativeTimeFormat` may be enough |
| Graph | `@xyflow/react` | 13.0.2 | 22.8M | installed (M3) | Per spec |
| Layout | `elkjs` | 0.12.1 | 22.1M | installed (M3) | Runs in a worker |
| Chat UI kit | `@assistant-ui/react` | 0.15 | 3.6M | rejected | Brings its own runtime and state model; ours is Durable's watch stream |

## Tests

| Need | Library | Weekly | Status |
|---|---|---|---|
| Unit / integration | `vitest` | n/a | installed |
| Component tests | `@testing-library/react` | 101.2M | pick (M1.8) |
| HTTP mocks in web tests | `msw` | 36.2M | pick (M1.8) |
| Browser end-to-end | `@playwright/test` | 138.8M | pick (M1.10); the `verify-pi-canopy` skill uses agent-browser |
