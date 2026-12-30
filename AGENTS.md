# pi-canopy

Spec: `.pi/plans/pi-canopy-spec.md`. Project skills: `.agents/skills/`.

Reference app (teej_dv's Ship studio), what each page is for and what we take or improve: `.pi/plans/research/reference-app.md`. Read it before designing a page or flow.

## Code layout: feature folders

Group code by feature, not by type. Do not create top-level `routes/`, `hooks/`, `stores/`, or `components/` folders for feature code.

- Put feature code in `packages/<pkg>/src/features/<name>/`: its routes, documents, tools, hooks, components, store, and its tests.
- Tests go in a `__tests__/` folder inside the folder whose code they test: `chat/transcript/__tests__/rows.test.ts` tests `chat/transcript/rows.ts` and imports it as `../rows` (user, 2026-12-17). `just check` fails on a test outside `__tests__/` in `core`, `web`, `shared` or `host` (`scripts/check-tests-location.ts`).
- When a feature folder passes about 15 non-test files, split it into sub-feature folders named for what the code does (`chat/composer/`, `threads/forks/`). Never by type: no `components/`, `hooks/`, `lib/` or `tests/` inside a feature. Tests stay next to the file they test.
- No barrel files. Do not create `index.ts` files that re-export, and do not add `export *`. Import the file that defines the symbol: `@/features/chat/composer/composer`, `@pi-canopy/shared/threads/thread-header`.
- `app/` composes features. `lib/` and `components/ui/` (shadcn) hold code with no feature knowledge and never import from `features/`.
- Use the `@/*` alias (`./src/*`) across features. Files inside one feature may import each other relatively, including `../` between its sub-folders. `bun lint` rejects import cycles, `../` that leaves a feature, absolute paths (`/…`, `file:`, `~/`, `C:\`), bare `src/…` or `packages/…`, and relative imports into another package.
- Exception: `packages/shared` uses relative imports only. It is consumed as source, so `@/` there resolves against the importing package (`bun lint` enforces this).

## Libraries over hand-rolled code

If a proven, widely used library does the job, use it instead of writing your own. Check weekly downloads and recent releases with `npm view <pkg>` (or the npm page) and name the numbers in your report. Node built-ins count as proven. Write your own only when no such library fits, and say why. Checked picks per area are in `.pi/plans/libraries.md`; start there and update it when a choice changes.

The runtime and package manager is Bun 1.5 (workspaces in the root `package.json`, settings in `bunfig.toml`, lockfile `bun.lock`). Core, the pi hosts, the scripts and the tests all run on Bun. What differs from a Node repo:

- Start tools that have a `node` shebang with `bun --bun <tool>` (`bun --bun vitest run <file>`). Without `--bun` they run on Node.
- Lint, format and their config are Bun's own: `bun run lint`, `bun fmt`, and `[lint]` and `[fmt]` in `bunfig.toml`. There is no oxlint, oxfmt, ESLint or Prettier.
- `bun --bun <tool>` puts a `node` that is really Bun first on PATH. A test that needs the real Node must take that folder off PATH (`terminal-pis.test.ts`).

Subagents never edit `package.json` while others run in parallel: ask the orchestrator to add the dependency. The orchestrator runs `bun add --cwd packages/<pkg> <dep>@<version>` (add `-d` for a dev dependency) and declares every package a workspace imports in that workspace's own `package.json`: installs are isolated, so an undeclared import fails.

## Skills per area

Load the skills for the area you touch before writing code, and pass them in `skills` when spawning a subagent. Project skills are in `.agents/skills/` (`scope: "local"`); the rest are global.

| Area                                                                                            | Skills                                                                                        |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Any TypeScript                                                                                  | `typescript-best-practices`                                                                   |
| `web/src/features/graph`                                                                        | `react-flow` (local), `vercel-react-best-practices`, `design`                                 |
| Other web UI (`chat`, `thread-actions`, `settings`)                                             | `vercel-react-best-practices`, `design`; add `shadcn` only when adding or restyling shadcn components, `mobile-native` only for touch, viewport, or keyboard work |
| A bug or failing test                                                                           | `systematic-debugging`, then `tdd` for the regression test                                    |
| Performance budgets (AC-10, layout < 300 ms)                                                    | `benchmark-optimization-loop`, `web-perf`                                                     |
| Reviewing a diff before reporting it done                                                       | `blast-radius`                                                                                |
| After M1: driving the real app                                                                  | `create-verification-skill` → `verify-pi-canopy`                                              |
| Docs, README, spec edits                                                                        | `technical-writing`                                                                           |

Full layout: spec §6.1. `no-restricted-imports` in `bunfig.toml` enforces the import boundary.

## Prompt cache

A node's system prompt and tool list must be the same bytes on every turn of a session: a changed byte makes the provider read the whole conversation again at full price. Put what changes (time, status, counts) in a message or a tool result.

## Orchestrating subagents

For the agent that spawns builders. Measured cost of not doing this: `.pi/audit/audit-report.md`.

- No tester agents and no test queue. Builders and you send shared or slow checks through `request_test`. Browser checks name a journey: `request_test({"test": ".agents/skills/verify-pi-canopy/scripts/journey.sh <name>"})`; `journey.sh --list` prints the names.
- Tests never reach the network, so they never make model calls: `scripts/vitest-offline-guard.ts` fails any connection that is not loopback. Script the model with `packages/host/src/features/testing/scripted-provider.ts`. A test that must call a real model goes behind `describe.skipIf(!LIVE)` and runs only on a one-off `PI_CANOPY_LIVE=1` run, which also turns the guard off.
- Subagents run only the tests for what they changed. A vitest run in a subagent that collects more than 30 test files stops before any test loads (`scripts/vitest-scope-guard.ts`, a plugin in every vitest config). The full suite runs once per merge batch through `request_test({"test": "just ci"})`, which the guard never stops.
- Batch notices. Collect what a builder needs to know and send it at its next slice boundary in one `subagent_message`, not one message per thought. A running builder reads each message as a new turn.
- One `just ci` (`just check` plus `just test`) per merge batch, after the merges, not after each merge. The coordinator reuses a recent PASS on the same commit with a clean tree; pass `force: true` only when you need a fresh run.
- Pass the skills from the table above for the area the slice touches, not every skill that might apply. Each one costs the builder context on every spawn.
- Start a new builder for each set of slices (or spawn with `keepAlive: false`) instead of feeding one builder slice after slice. A long-lived builder compacts, and after compaction it re-reads the files it already knew.
- Write each brief from `.pi/tasks/_TEMPLATE.md`.

## Commits: one per slice

The user asked for this (2026-11-23). It overrides the global "never commit unless asked" rule for slice work in this repo. Pushing still needs an explicit ask.

- New tests (user, 2026-12-28): test the main behaviour, bugs that already happened, and anything that could lose work, merge wrongly or skip a permission check. Assume the rest is right: inputs the types rule out, library behaviour, simple pass-through code. Extend an existing test before adding one.
- Benchmarks (user, 2026-12-28): only for work on speed, once at the end, and only the part that changed.
- Test per feature, not per slice (user, 2026-12-16). A feature is a set of slices that ship one user-facing thing, such as S42b's run card, peek and graph badge.
  - Per slice: `bun run typecheck` in each package you touched, `bun run lint` from the repo root, `bun fmt <your paths>`, and `bun --bun vitest run <file>` on only the test file you are writing. Skip `just check`, `just test-affected` and browser journeys. Commit the slice once these pass.
  - Once the feature's last slice is in: run `just check` and `just test-affected` once, then its journey once against a kept instance (`driver.sh launch`, then `journey.sh "$RUN" <name>`; never a fresh launch per run). Fix what fails in new commits and rerun only the failing test files or journey.
  - `just test-affected` runs the tests whose imports changed since their last run, the tests that read files they don't import, and the full suite after a lockfile, tsconfig or config change (`scripts/test-affected.ts`). The full suite (`just ci`) runs once per merge batch. In a subagent the scope guard still applies; past 30 files, use `request_test`.
- Commit only the paths your slice owns. Other agents work in the same tree, so never run `git add -A`, `git add .` or `git commit -a`. Use `git add <paths> && git commit -m "<msg>" -- <paths>`.
- Name the folders your slice created, never a shared parent: `packages/web/src/features/chat-list`, not `packages/web/src/features`. A parent folder sweeps in other agents' unfinished files. After committing, run `git show --stat HEAD` and check that every file listed is yours.
- Include your package's `package.json` and the root `bun.lock` if you changed dependencies. The lockfile can also carry another agent's in-flight dependencies; that is fine.
- If `.git/index.lock` exists, another commit is running. Wait 2 seconds and retry, up to 5 times. Never delete the lock file.
- Message format: Conventional Commits with the package as scope, plus a `Slice:` trailer.

  ```
  feat(core): read a tree's pull requests

  Slice: S12
  ```
- Fixes after review go in a new commit. Never amend.
