# Skills and packages install: specification

Status: confirmed by the user on 2026-11-25 through an interview and a grilling session.
Research: `.plans/research/skills-packages-install.md` (endpoints, library APIs, file paths, risks).

## 1. Context and problem

pi-canopy reads skills and pi extensions that already exist on disk, and lets the user switch them on or off in Settings. To get a new skill or pi package today, the user leaves pi-canopy, runs `npx skills add` or `pi install` in a terminal, and comes back.

This feature adds search, install, update and uninstall to Settings, for one project or for all projects.

Current code this builds on:

- Skill detection: `packages/server/src/features/skills/detect.ts`, `skillDirs()`. It scans `~/.pi/agent/skills`, `~/.agents/skills`, `<project>/.agents/skills` and `<project>/.pi/skills`, and reads from disk on every catalog call.
- Skill switches: `packages/server/src/features/skills/catalog.ts`, `last-seen.ts`. A skill with no switch is on (`DEFAULT_SKILL_ENABLED`).
- Extension detection: `packages/server/src/features/extensions/detect.ts`, `listPackages()`. It reads only `~/.pi/agent/settings.json` and resolves paths with `getInstalledPath(source, "user")`.
- Tools that need a restart: `toolsNeedRestart` in `packages/server/src/features/extensions/catalog.ts` and `packages/shared/src/features/extensions/extension-view.ts`.
- Routes: `apiRoutes` in `packages/shared/src/features/api/endpoints.ts`.
- Settings UI: `packages/web/src/features/settings/` (`global-settings-tab.tsx`, `project-settings-tab.tsx`, `switches/skills-section.tsx`, `switches/extensions-section.tsx`, `switches/switch-row.tsx`).
- Server start: `justfile` recipe `server` runs `pnpm --filter @pi-canopy/server dev` (`tsx watch src/app/main.ts`).

## 2. Goals and non-goals

### Goals

- G1. Search skills.sh and the pi package catalog from Settings.
- G2. Install a skill or package for the current project (default) or globally (explicit).
- G3. Show what will be installed before the user confirms.
- G4. Update and uninstall items that pi-canopy installed, and never touch anything else.
- G5. Make a newly installed package's tools available through a Restart button.

### Non-goals

- Using a package's pi prompts or themes inside pi-canopy. The preview mentions them only.
- Background or scheduled update checks.
- A separate Browse or marketplace page.
- Editing pi's `~/.pi/agent/trust.json`.
- Sharing project installs through git. Project skills go to `.pi/skills`, which the user's global gitignore hides.
- Installing skills from a local folder path.

## 3. Users and workflows

Any paired device can use every workflow below. Paired devices already run agents with full shell access, so installing adds no new power.

### W1. Install a skill from search

1. In Settings, the user opens the Project tab (or the Global tab) and taps **Add** in the Skills section.
2. The user types at least 2 characters. Results show name, source (`owner/repo`) and install count.
3. The user picks a result. The server stages the source in a temporary folder and returns a preview (FR-8).
4. The user confirms. The skill lands in the scope's folder, switched off, with a marker file.
5. The new row appears in the Skills list with a scope badge and Update and Uninstall actions.

### W2. Install from a pasted source

Same as W1, but in step 2 the user pastes `owner/repo`, a GitHub URL, or `npm:<name>`. A repo that holds several skills lists all of them with descriptions; the user ticks one or more.

### W3. Install a package

1. The user taps **Add** in the Extensions section and searches, or pastes `npm:<name>`.
2. Results show name, description, version and weekly downloads.
3. The preview shows the pi manifest, dependencies, install scripts (flagged), and any prompts or themes the package also contains.
4. A toggle "Run install scripts" is off by default. Turning it on shows a warning.
5. On confirm, the package installs. Its extension row appears switched off (existing FR-E2 default). Skills it bundles appear in the Skills list as "from `<package>`", switched off.
6. The restart banner appears if the package provides tools.

### W4. Global install

Same as W1 to W3, started from the Global tab. Before installing, a separate confirmation dialog shows:

- the exact path or file that will be written;
- that the user's own pi CLI sessions and every pi-canopy project will load it;
- for a package, that it runs code in all of them;
- the source and pinned version.

The user must tick a checkbox before the Install button becomes active. Focus starts on Cancel.

### W5. Check for updates and update

1. The user taps **Check for updates** in the Skills or Extensions section. Nothing is checked automatically.
2. Each canopy-installed item with a newer commit or version shows an **Update** action.
3. Update shows a diff before confirming: the `SKILL.md` diff for a skill; for a package, the version change plus changes to the manifest, dependencies and install scripts.
4. On confirm, the item updates. Its on/off switch keeps its current state.

### W6. Uninstall

1. The user taps **Uninstall** on a canopy-installed row and confirms.
2. For an enabled package, pi-canopy first switches it off, then removes it, then shows the restart banner if its tools are loaded. Runs in progress finish.
3. The switch record and the last-seen record are removed, so no "Missing" row remains.

### W7. Restart

1. The restart banner shows a **Restart** button.
2. The confirmation dialog lists running threads: "N runs will pause and resume after the restart."
3. On confirm, the server shuts down gracefully and exits with the restart exit code. The `just` recipe starts it again. Durable runs resume (verified in the M0 spike: `Harness.open` and `resume()` finish a run killed mid-tool-call).
4. The web app reconnects and the banner disappears once the tools are loaded.

## 4. Functional requirements

### Search

- FR-1. `GET` skill search proxies `https://skills.sh/api/search?q=<q>` through the server. The browser never calls skills.sh. Queries shorter than 2 characters are rejected with 400 before any outbound call.
- FR-2. The skill search response is parsed with a zod schema. A response that does not parse returns a clear error, not a crash.
- FR-3. Skill search results are cached in memory for 60 seconds per query.
- FR-4. `GET` package search queries `https://registry.npmjs.org/-/v1/search` with `keywords:pi-package` plus the user's text, sorted by weekly downloads. All `pi-package` results are listed, not only those pi.dev shows.
- FR-5. A package's type (extension, skill, prompt, theme) is read lazily from `https://registry.npmjs.org/<name>/latest` (`pi` field or conventional folders) when the user opens a result.
- FR-6. The web UI debounces search input.

### Sources

- FR-7. Accepted pasted sources: `owner/repo`, `owner/repo/skill`, `https://github.com/owner/repo[/tree/<ref>/<path>]`, and `npm:<name>[@<version>]`. Anything else is rejected with a message that names the accepted forms.

### Preview

- FR-8. Skill preview: the server stages the source into a temporary folder with the `skills` library (`resolveSource`, then `installSkills` with `mode: "copy"`, `lockfile: false`, `telemetry: false`, `symlinks: "reject"`, `duplicates: "error"`). It returns, per skill found: name, description, rendered-ready `SKILL.md` text, file list, source, and the resolved commit.
- FR-9. Package preview returns: name, exact version, description, weekly downloads, repository link, the `pi` manifest, `dependencies`, the `scripts` entries with `preinstall`, `install` and `postinstall` flagged, and counts of bundled prompts and themes with the note "used by the pi CLI only".
- FR-10. Every preview shows the target path for the chosen scope.

### Install

- FR-11. Skill targets: project scope `<project>/.pi/skills/<name>/`; global scope `~/.pi/agent/skills/<name>/`.
- FR-12. Package targets: project scope through `DefaultPackageManager.installAndPersist(source, { local: true })` (pi writes `<project>/.pi/settings.json` and `<project>/.pi/npm/` or `.pi/git/`); global scope through `installAndPersist(source)` (`~/.pi/agent/settings.json`, `~/.pi/agent/npm/` or `git/`). The manager uses `SettingsManager.create(projectPath, agentDir, { projectTrusted: true })` and `commandOutput: "capture"`.
- FR-13. Packages are pinned: the settings entry is `npm:<name>@<exact version>` or a git source at a commit.
- FR-14. npm lifecycle scripts are off by default. The per-install toggle turns them on. Implementation must verify how to pass `--ignore-scripts` to pi's npm command (the research left this unverified).
- FR-15. A newly installed skill is switched off: install writes an explicit off switch for that scope.
- FR-16. Skills bundled in a package are listed in the Skills list tagged "from `<package>`", with their own switch, off by default. They are removed only by uninstalling the package.
- FR-17. Name clash: if a skill with the same name exists in the target folder, install is refused, and the preview offers a rename field. If the same name exists in the other scope, install proceeds with a warning that the project skill shadows the global one.
- FR-18. A pasted repo with several skills lists them all; the user can install any subset in one confirm.
- FR-19. Installs are serialized per scope folder. A second install for the same scope waits or is refused with "Another install is running".
- FR-20. Each install has a timeout (default 5 minutes). On timeout it is treated as a failure (FR-30).
- FR-21. The `skills` library runs with telemetry off (`telemetry: false`, and `DISABLE_TELEMETRY=1` in its environment).

### Ownership record

- FR-22. Every skill installed by pi-canopy gets `.canopy-install.json` inside its folder: `{ source, skill, commit, scope, installedAt, version: 1 }`.
- FR-23. Every package installed by pi-canopy gets an entry in a canopy file under that scope's `.pi` (`<project>/.pi/canopy-installs.json` or `~/.pi/agent/canopy-installs.json`), keyed by source: `{ source, version, scope, scriptsAllowed, installedAt }`.
- FR-24. Only items with a record show Update and Uninstall. All other items show a "Local" badge and no actions. pi-canopy never deletes or changes an item without a record.

### Update

- FR-25. **Check for updates** runs only on click. Skills: compare the recorded commit with the source's current commit (`git ls-remote` or the GitHub API). Packages: compare the recorded version with npm `latest`.
- FR-26. Update shows a diff and requires confirmation. It installs to staging first and replaces the old version only after staging succeeds. The switch state is kept.

### Uninstall

- FR-27. Skill uninstall deletes the folder, the switch and the last-seen record for that scope.
- FR-28. Package uninstall switches the extension off first, then calls `removeAndPersist(source, { local })`, then removes the canopy record and switches. If the package's tools are loaded, the restart banner shows.

### Restart

- FR-29. A `POST` restart endpoint performs the existing graceful shutdown (`shutDown` in `packages/server/src/app/create-server.ts`) and exits with a dedicated restart exit code. The `server` recipe in the justfile (and any start recipe) relaunches the server when it exits with that code, and stops on any other exit code.

### Failure

- FR-30. A failed skill install leaves no files in the target folder (staging guarantees this). A failed package install calls `removeAndPersist` for the same source and scope to undo partial state.
- FR-31. The dialog shows the last 40 lines of install output and a Retry button.

### Detection changes

- FR-32. `listPackages` reads both `~/.pi/agent/settings.json` and `<project>/.pi/settings.json`, resolves each with the matching scope (`"user"` or `"project"`), and uses scope-qualified ids (`package:user:<source>`, `package:project:<source>`). Existing ids need a migration of stored switches.
- FR-33. `ExtensionView` gains a `scope` field and an `installedBy: "canopy" | "local"` field. Skill views gain the same two fields plus an optional `fromPackage`.
- FR-34. Skill detection includes skills provided by packages, found through `DefaultPackageManager.resolve()`.

## 5. States, data and interfaces

### Routes (added to `apiRoutes`)

| Route | Purpose |
| --- | --- |
| `GET /catalog/skills?q=` | Skill search (FR-1) |
| `GET /catalog/packages?q=&from=` | Package search (FR-4) |
| `POST /installs/preview` `{ kind, source, scope, projectId? }` | Stage and return a preview (FR-8, FR-9) |
| `POST /installs` `{ previewId, picks?, rename?, scriptsAllowed?, globalConfirmed? }` | Install from a staged preview |
| `POST /installs/check-updates` `{ kind, scope, projectId? }` | FR-25 |
| `POST /installs/update` `{ kind, id, scope, projectId? }` | FR-26 |
| `DELETE /installs` `{ kind, id, scope, projectId? }` | FR-27, FR-28 |
| `POST /server/restart` | FR-29 |

Exact paths and names follow existing `apiRoutes` conventions during implementation. All bodies and responses use zod schemas in `packages/shared`.

A global install request without `globalConfirmed: true` is refused with 400.

Staged previews expire after 15 minutes. Their temporary folders are deleted on expiry, on install, and on server start.

### Install dialog states

`search → previewing → preview → (global-confirm) → installing → done | failed`. `failed` offers Retry, which returns to `previewing`.

## 6. Architecture and implementation constraints

- New feature folder: `packages/server/src/features/installs/` for staging, install, update, uninstall, records and catalog clients. If it grows past about 15 files, split into `installs/catalogs/` and `installs/packages/`. Shared schemas in `packages/shared/src/features/installs/`. Web code in `packages/web/src/features/settings/installs/`.
- Dependency: `skills` npm package (1.9.0, 5,797,632 downloads in the week 2026-11-17..23, last published 2026-11-16, Node ≥ 22.20.0). Add it with `pnpm add --filter @pi-canopy/server skills@1.9.0`. Record it in `.plans/libraries.md`.
- Packages use pi's `DefaultPackageManager` from `@earendil-works/pi-coding-agent`; no new dependency.
- No barrel files. Use the `@/` alias across features.
- Skills to load per area: `typescript-best-practices`, `pi-durable` (server), `shadcn`, `vercel-react-best-practices`, `design`, `mobile-native` (web dialog).

## 7. Failure handling and observability

- Every install, update and uninstall is logged with kind, source, scope, result and duration.
- Catalog errors (skills.sh or npm down, unparseable response) show an inline error in the dialog. Pasting a source still works.
- Install output is captured, not streamed to the server's terminal.

## 8. Security, privacy and accessibility

- Skills are prompt text the model follows; packages run code in the server process once enabled. Both start switched off.
- npm install scripts are off by default (FR-14).
- Catalog names, descriptions and counts are untrusted. Render them as text, never as HTML. `SKILL.md` is rendered with the existing markdown renderer, which must not run scripts or load remote images without the current chat rules.
- Global installs need the separate confirmation (W4) and a server-side `globalConfirmed` check.
- `symlinks: "reject"` prevents a skill repo from linking outside its folder.
- The dialog is a full-screen sheet on phones. All actions are reachable by keyboard; focus moves into the dialog and returns to the Add button on close.

## 9. Migration and rollout

- FR-32 changes package ids. Existing stored switches with `package:<source>` ids are migrated to `package:user:<source>` on first read.
- The restart loop changes the `server` recipe. It must keep `tsx watch` behaviour for code edits.

## 10. Test plan and acceptance criteria

- AC-1. Searching "react" on the Project tab, picking a skill and confirming creates `<project>/.pi/skills/<name>/SKILL.md` and `.canopy-install.json`, and the row shows switched off with a "project" badge.
- AC-2. Pasting `owner/repo` with three skills lists three; ticking two installs exactly two.
- AC-3. Installing a skill whose name exists in the target folder is refused; installing it with a new name succeeds.
- AC-4. A global skill install without the checkbox cannot be sent from the UI, and the server refuses a request without `globalConfirmed`.
- AC-5. A project package install writes `<project>/.pi/settings.json`, the row shows "project", and after Restart its tools are available to a run.
- AC-6. A package install with scripts off does not run its `postinstall` (test with a fixture package whose `postinstall` writes a file).
- AC-7. A package that bundles a skill shows that skill as "from `<package>`", switched off.
- AC-8. A hand-written skill shows "Local" with no Uninstall or Update action.
- AC-9. Uninstalling a canopy skill removes its folder and leaves no "Missing" row.
- AC-10. Uninstalling an enabled package switches it off, removes it from settings, and shows the restart banner.
- AC-11. A skill install that fails at staging leaves the target folder unchanged; a package install that fails leaves no settings entry and no files.
- AC-12. Check for updates makes no network call until clicked. After a source changes, Update shows a diff, and the switch state is the same after updating.
- AC-13. Restart with one running thread lists it in the dialog; after restart the run resumes and finishes.
- AC-14. Detection lists a project package installed by `pi install -l` outside pi-canopy, as "Local".

Tests use local fixtures (a local git repo of skills, a local npm tarball) so they run offline. Live skills.sh and npm calls are covered by one opt-in smoke test.

## 11. Open questions and assumptions

- Assumption: `npmCommand` (or a pi package manager option) can pass `--ignore-scripts`. Verify before FR-14; if not, run npm directly for the install step.
- Assumption: the `skills` library stages correctly with `agents: ["universal"]` and `cwd` set to a temporary folder.
- Unknown: skills.sh and npm search rate limits. FR-3 caching and FR-6 debounce are the only protection planned.
- Unknown: the exact settings string pi writes for a pinned `npm:<name>@<version>`.
