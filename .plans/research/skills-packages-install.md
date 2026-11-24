# Feasibility: install skills and pi packages from pi-canopy Settings

Research by subagent `research-catalogs`, 2026-11-25. Read-only: web fetches, repo and `node_modules` reads. Nothing was installed. "Verified" means fetched or read; "unverified" means inferred or not run.

## Result

- **Skills (skills.sh):** feasible. The `skills` CLI's search endpoint is public and needs no authentication. The `skills` npm library can install, but it targets `.agents/skills`, not `.pi/skills`, so install into a staging dir and move.
- **Packages (pi catalog):** feasible. pi.dev has no usable API, but its catalog is npm keyword `pi-package`, which the npm registry search API can query. Install and uninstall can use pi's `DefaultPackageManager` from Node, in both scopes.
- **Detection today:** project and global skill folders are detected, and new files appear without a restart. Package detection reads only the global `settings.json`, so it misses project packages and skills that a package provides.
- **Extension tools:** a new package's tools need a server restart (`toolsNeedRestart` exists).

## A. skills.sh

### Search

- `GET https://skills.sh/api/search?q=react` returns JSON, no auth (verified). Item: `{"id":"vercel-labs/agent-skills/vercel-react-best-practices","source":"vercel-labs/agent-skills","skillId":"vercel-react-best-practices","name":"vercel-react-best-practices","installs":929036}`. The response also has `searchType` (`fuzzy` for one word, `semantic` for several) and `count`. `q` needs 2+ characters (else 400). `owner=` filters by GitHub owner.
- Source: `src/find.ts` in vercel-labs/skills, `SEARCH_API_BASE = process.env.SKILLS_API_URL || 'https://skills.sh'`.
- This endpoint is undocumented, so parse it with zod.
- The official v1 API (`/api/v1/skills/search`, `/audit/{source}/{skill}`) needs a Vercel OIDC token: unauthenticated it returns `401 authentication_required`. Not usable from a local app.
- Terms: rate-limited per IP, no numbers for this endpoint; caching is encouraged. skills.sh does not guarantee skill safety and tells users to review `SKILL.md` and the source repo.
- Proxy search through the server with a short cache; debounce in the UI. Never call skills.sh from the browser.

### The `skills` package

- npm `skills@1.9.0`, MIT, `engines.node >=22.20.0`, ~700 KB unpacked, provenance attested. 5,797,632 downloads in the week 2026-11-17..23.
- CLI: `npx skills add owner/repo --skill <name> -a pi -y` is non-interactive; `-g` global, `--copy`, `owner/repo@<tag|sha>` pins.
- Where the CLI writes for pi: project `<cwd>/.agents/skills/`, global `~/.agents/skills/`. It cannot target `.pi/skills`. It also writes `skills-lock.json`.
- Library (docs/api.md): `resolveSource` (preview a repo's skills), `installSkills` with `ref`, `mode: 'copy'`, `lockfile: false`, `telemetry: false`, `duplicates: 'error'`, `symlinks: 'reject'`, `agents: ['universal']`. It never prompts or exits; `source.commit` gives the checked-out commit.
- Telemetry is off with `telemetry: false`, `DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1`.
- Alternative: `git clone --depth 1` plus pi's `loadSkillsFromDir`. That means hand-rolling clone, discovery and pinning.

## B. pi packages

### Catalog

- `https://pi.dev/api/packages?q=mcp` returns 501 "API routes are reserved for future features." The HTML page supports `?q=`, `?type=`, `?page=`; do not scrape it.
- packages.md: "The `pi-package` keyword makes an npm package eligible for discovery in the Pi package gallery".
- `GET https://registry.npmjs.org/-/v1/search?text=keywords:pi-package&size=3` returned `total: 14305` (pi.dev shows 5,621, so it filters further by an unknown rule). Items carry name, version, description, links, weekly/monthly downloads, publisher. Search with `text=keywords:pi-package+<query>`, page with `from`.
- Package type (extension, skill, prompt, theme) is not in search results. Read `pi` in `https://registry.npmjs.org/<name>/latest` when a row is opened.

### Install (`@earendil-works/pi-coding-agent@1.6.0`, `dist/core/package-manager.js`)

| | Global (`pi install npm:x`) | Project (`pi install -l npm:x`) |
|---|---|---|
| Settings | `~/.pi/agent/settings.json` `packages` | `<project>/.pi/settings.json` `packages` |
| npm files | `~/.pi/agent/npm/node_modules/<name>` | `<project>/.pi/npm/node_modules/<name>` |
| git files | `~/.pi/agent/git/<host>/<path>` | `<project>/.pi/git/<host>/<path>` |
| Trust | not needed | required, else "Project is not trusted; refusing to access project package storage" |

- npm runs `npm install <spec> --prefix <root> --legacy-peer-deps --no-audit --no-fund`, with no `--ignore-scripts`: **lifecycle scripts run at install time**.
- The install root gets a `.gitignore` of `*`.
- Programmatic API in both scopes: `DefaultPackageManager.installAndPersist(source, {local?})`, `removeAndPersist(source, {local?})`, `getInstalledPath(source, "user" | "project")`, `listConfiguredPackages()`, `resolve()` (extensions, skills, prompts, themes with scope), `setProgressCallback`, `commandOutput: "capture"`.
- Writes go through the `SettingsManager` passed in: use `SettingsManager.create(projectPath, agentDir, { projectTrusted: true })`, not `inMemory()`.
- Uninstall: `npm uninstall <name> --prefix <root>` and the settings entry is removed; git clones are deleted.
- A running pi CLI session needs `/reload` to see new settings.

## C. Current pi-canopy code

- **Skills** (`features/skills/`): `detect.ts` scans `~/.pi/agent/skills`, `~/.agents/skills`, `<project>/.agents/skills`, `<project>/.pi/skills` on every catalog call. A dropped-in skill appears on the next Settings load or run. Switches live in canopy config; a skill with no switch is on. Skills provided by a package are not scanned.
- **Extensions** (`features/extensions/`): `detect.ts` lists `~/.pi/agent/extensions`, `<project>/.pi/extensions` and packages from `<agentDir>/settings.json` only, through `getInstalledPath(source, "user")` with `SettingsManager.inMemory()`. Project packages are missed, and a project package would resolve to the wrong path. Ids are `package:<source>`, so one package in both scopes would collide. Tools are built once at start; `toolsNeedRestart` flags new ones. Extensions default off.
- **Web** (`features/settings/`): `switches/skills-section.tsx` and `switches/extensions-section.tsx` render `SwitchList` rows. The Global and Project tabs map to the two install scopes.

## Scope matrix

| | Skill, project | Skill, global | Package, project | Package, global |
|---|---|---|---|---|
| Lands in | `<project>/.pi/skills/<name>/` | `~/.pi/agent/skills/<name>/` | `<project>/.pi/settings.json` + `<project>/.pi/npm/` | `~/.pi/agent/settings.json` + `~/.pi/agent/npm/` |
| Detected today | yes | yes | no | yes (folder only) |
| Must change | install code only | install code only | read project settings, `"project"` scope, scope-qualified ids | scan package-provided skills via `manager.resolve()` |
| Uninstall | delete folder, record, switch | same | `removeAndPersist(src, {local: true})` | `removeAndPersist(src)` |
| Also affects | pi CLI in that project, if trusted | your own pi CLI and every project | pi CLI in that project, after trust and `/reload` | your own pi CLI and every project |

## D. Risks and UI rules

- Packages run code: npm scripts at install, extensions in the server process once enabled.
- Skills are prompt text the model follows, and may tell it to run programs.
- Unpinned sources can change; catalog names, descriptions and counts are untrusted display text.

UI rules:

1. Before install, show source link, owner, installs or weekly downloads, the version or commit to install, and the target path.
2. Skills: preview the rendered `SKILL.md` and file list from staging. Packages: show the `pi` manifest, `scripts` (flag `preinstall`/`postinstall`) and dependencies.
3. Pin: record the skill commit; write `npm:name@version` for packages. Updates are manual.
4. Project scope is the default. Global is an explicit choice.
5. Global needs its own confirmation: the exact path written, that it reaches the user's own pi CLI and every project, that a package runs code there; a checkbox, focus on Cancel.
6. Keep a canopy record of what canopy installed (source, commit, scope, time) so uninstall touches only those items.
7. Uninstall also clears the switch and last-seen record, or a "Missing" row remains.
8. Serialize installs per project, show the npm output tail on failure, apply a timeout.

## Git ignore and sharing

`~/.config/git/ignore` ignores `.pi/`, so `.pi/skills`, `.pi/settings.json` and `.pi/npm` are never committed: personal installs, not shared with teammates or fresh clones. `.agents/skills/` is not ignored and the `skills` CLI uses it for projects, so it is the destination for a shared project install.

## Decisions (2026-11-25)

The user decided:

- Project skills always install to `<project>/.pi/skills/<name>/`. No shared `.agents/skills` option.
- A newly installed skill is switched off until the user turns it on.
- Package installs run without npm lifecycle scripts by default. A per-install toggle turns them on, after a warning.
- After a package install, show the existing restart notice with a Restart button. Never restart without the user.

Defaults chosen by the orchestrator, open to change:

- Global skills install to `~/.pi/agent/skills/<name>/`.
- Use the `skills` npm library (1.9.0, 5,797,632 downloads in the week 2026-11-17..23, last published 2026-11-16) rather than a hand-rolled git clone. AGENTS.md prefers proven libraries.
- The package search lists every npm `pi-package` result, sorted by weekly downloads.
- Canopy never writes pi's `trust.json`. For a project scope it passes `projectTrusted: true` to its own `SettingsManager` only.
- The server runs under `tsx watch`, which restarts on file changes, not on exit. The Restart button's design is open.

## Unverified

npm search rate limits; pi.dev's filter rule; `SettingsManager.inMemory()` write and trust behaviour; the settings string for an unversioned install; `npmCommand` accepting `--ignore-scripts`; the `skills` library's behaviour with `cwd` set to a staging dir; skills.sh rate limits; whether canopy clears a switch on skill deletion.
