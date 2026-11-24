# pi-canopy

Spec: `.plans/pi-canopy-spec.md`. Project skills: `.agents/skills/`.

## Code layout: feature folders

Group code by feature, not by type. Do not create top-level `routes/`, `hooks/`, `stores/`, or `components/` folders for feature code.

- Put feature code in `packages/<pkg>/src/features/<name>/`: its routes, documents, tools, hooks, components, store, and colocated `*.test.ts(x)`.
- When a feature folder passes about 15 non-test files, split it into sub-feature folders named for what the code does (`chat/composer/`, `threads/forks/`). Never by type: no `components/`, `hooks/`, `lib/` or `tests/` inside a feature. Tests stay next to the file they test.
- No barrel files. Do not create `index.ts` files that re-export, and do not add `export *`. Import the file that defines the symbol: `@/features/chat/composer/composer`, `@pi-canopy/shared/threads/thread`.
- `app/` composes features. `lib/` and `components/ui/` (shadcn) hold code with no feature knowledge and never import from `features/`.
- Use the `@/*` alias (`./src/*`) across features. Files inside one feature may import each other relatively, including `../` between its sub-folders. oxlint rejects import cycles, `../` that leaves a feature, absolute paths (`/…`, `file:`, `~/`, `C:\`), bare `src/…` or `packages/…`, and relative imports into another package.
- Exception: `packages/shared` uses relative imports only. It is consumed as source, so `@/` there resolves against the importing package (oxlint enforces this).

## Libraries over hand-rolled code

If a proven, widely used library does the job, use it instead of writing your own. Check weekly downloads and recent releases with `npm view <pkg>` (or the npm page) and name the numbers in your report. Node built-ins count as proven. Write your own only when no such library fits, and say why. Checked picks per area are in `.plans/libraries.md`; start there and update it when a choice changes.

The package manager is pnpm (workspaces in `pnpm-workspace.yaml`, lockfile `pnpm-lock.yaml`). Node stays at 24 via fnm.

Subagents never edit `package.json` while others run in parallel: ask the orchestrator to add the dependency. The orchestrator runs `pnpm add --filter @pi-canopy/<pkg> <dep>@<version>` (add `-D` for a dev dependency) and declares every package a workspace imports in that workspace's own `package.json`: pnpm does not hoist, so an undeclared import fails.

## Skills per area

Load the skills for the area you touch before writing code, and pass them in `skills` when spawning a subagent. Project skills are in `.agents/skills/` (`scope: "local"`); the rest are global.

| Area                                                                                            | Skills                                                                                        |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Any TypeScript                                                                                  | `typescript-best-practices`                                                                   |
| Server code that calls Pi Durable (`threads`, `runs`, `build`, `sync`, `models`, `lib/durable`) | `pi-durable` (local)                                                                          |
| `server/src/features/context-economy`                                                           | `context-economy-port` (local), `pi-durable` (local)                                          |
| `web/src/features/graph`                                                                        | `react-flow` (local), `vercel-react-best-practices`, `design`                                 |
| Other web UI (`chat`, `thread-actions`, `settings`)                                             | `shadcn`, `vercel-react-best-practices`, `design`; add `mobile-native` for chat (phone-first) |
| A bug or failing test                                                                           | `systematic-debugging`, then `tdd` for the regression test                                    |
| Performance budgets (AC-10, layout < 300 ms)                                                    | `benchmark-optimization-loop`, `web-perf`                                                     |
| Reviewing a diff before reporting it done                                                       | `blast-radius`                                                                                |
| After M1: driving the real app                                                                  | `create-verification-skill` → `verify-pi-canopy`                                              |
| Docs, README, spec edits                                                                        | `technical-writing`                                                                           |

Full layout: spec §6.1. oxlint `no-restricted-imports` enforces the import boundary once the packages exist.

## Commits: one per slice

The user asked for this (2026-11-23). It overrides the global "never commit unless asked" rule for slice work in this repo. Pushing still needs an explicit ask.

- Commit each slice once its checks pass: `pnpm run typecheck`, `pnpm run lint`, `pnpm test`, and `pnpm exec oxfmt --check <your paths>` (or `just check`).
- Commit only the paths your slice owns. Other agents work in the same tree, so never run `git add -A`, `git add .` or `git commit -a`. Use `git add <paths> && git commit -m "<msg>" -- <paths>`.
- Name the folders your slice created, never a shared parent: `packages/web/src/features/chat-list`, not `packages/web/src/features`. A parent folder sweeps in other agents' unfinished files. After committing, run `git show --stat HEAD` and check that every file listed is yours.
- Include your package's `package.json` and the root `pnpm-lock.yaml` if you changed dependencies. The lockfile can also carry another agent's in-flight dependencies; that is fine.
- If `.git/index.lock` exists, another commit is running. Wait 2 seconds and retry, up to 5 times. Never delete the lock file.
- Message format: Conventional Commits with the package as scope, plus a `Slice:` trailer.

  ```
  feat(server): context economy filters, blob store and recall

  Slice: M1.5
  ```
- Fixes after review go in a new commit. Never amend.
