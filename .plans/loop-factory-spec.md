# pi-canopy loop factory: projects, feature drivers, skills and extensions

Status: agreed in interview and grill on 2026-11-24. Extends `.plans/pi-canopy-spec.md` (the base spec). Where they conflict, this spec wins; each override is named.

## 1. Context and problem

pi-canopy runs a tree of agent threads per root. Each root binds one git repo (base spec FR-1, `packages/shared/src/features/threads/thread-doc.ts`). Today:

- All roots of all repos share one Graph, Tracker, Chats and Next. There is no notion of a project.
- Improve (base spec W13, `packages/server/src/features/improve/`) changes only pi-canopy's own checkout. It has one root marked `system: "improve"`. Each Start opens a side quest with a Build/Discuss toggle.
- Plans exist (W12, `packages/server/src/features/plans/`, `threads/forks/propose-threads.ts`): the agent proposes threads, a plan card shows, and Launch creates them as forks of the proposing thread.
- The agent gets no skills and no pi extensions. Only the ported context-economy extension runs (`packages/server/src/features/context-economy/`).
- The ⋯ menu in `packages/web/src/app/app-shell.tsx` is a plain dropdown.

The goal is a "software loop factory": you pick a project, talk through a feature, and the factory turns it into a tree of build threads. It feeds results back, iterates until the feature is complete, and lands it on the base branch. Your existing pi skills and extensions are available along the way.

## 2. Goals and non-goals

### Goals

- G1. Many projects, one per repo path. Each has its own canopy: roots, Graph, Tracker, Chats, Next, Improve and settings.
- G2. Improve is a per-project feature workshop. A discussion becomes a feature root with a HEAD and branches, and the Improve thread drives it in waves until the feature is complete.
- G3. Skills from the pi CLI's skill folders and extensions from pi's extension folders run inside canopy threads. They can be switched on globally, per project, and per thread.
- G4. A ⋯ menu modelled on the reference screenshot, with a status card and project actions.

### Non-goals

- Pushing to any remote. Merges are local only.
- Editing pi's own files (`~/.pi/agent/settings.json`, skill or extension files). Canopy only reads them.
- Running TUI parts of extensions: commands, shortcuts, `ctx.ui` widgets, custom renderers.
- Migrating existing data. There is none. W13's single self-improve root is replaced, not migrated.
- Multi-user access. The trust model stays one user (base spec §8).

## 3. Terms

| Term | Meaning |
|---|---|
| Project | A registered repo path with a name, a base branch and settings. Every root belongs to exactly one project. |
| Canopy (of a project) | Everything scoped to that project: its roots, views, Improve root and settings. |
| Improve root | One per project, marked `system: "improve"`. It holds feature discussions (Improve threads). |
| Improve thread / driver | A Discuss thread in the Improve root. It discusses one feature and, after the first Launch, drives that feature root. |
| Feature root | A normal root created by Launch from an Improve thread. Its HEAD starts with the feature brief. It is linked to its driver. |
| HEAD | The root conversation of a root (base spec). In a feature root it is read-only, except for the merge and cleanup tools. |
| Wave | One proposal from the driver that gets launched into the feature root. |
| Skill | A folder with `SKILL.md` (frontmatter `name`, `description`), as the pi CLI reads it. |
| Extension | A pi CLI extension: a module whose default export is a factory `(pi: ExtensionAPI) => void`, from `~/.pi/agent/extensions` or a pi package. |

## 4. Users and workflows

### F1. Add and switch projects

1. ⋯ → **Add project**. A dialog has a path field with server-side autocomplete and a folder browser. The browser starts at the allowed browse roots (default `~`).
2. Only git repos can be selected. If the named folder is empty or missing, the dialog offers **git init** (it creates the folder and runs `git init -b main`).
3. **Setup** step: name (default: folder name), base branch (default: the current branch), default model and mode, build limit, then skills and extensions. Every field except name can be skipped.
4. On save the project appears in the switcher and the app opens `/p/<projectId>/next`.
5. ⋯ → **Switch project** lists projects with branch and short HEAD sha. A project with threads that need you shows a dot and a count.

### F2. Discuss a feature and grow it

1. `/p/<id>/improve` → type a feature idea → **Start**. Start always opens a Discuss thread in the project's Improve root. The W13 Build/Discuss toggle is removed.
2. You and the agent talk. When the agent judges the feature clear, it calls `propose_threads`. A plan card shows the proposed nodes, each with its parent, dependencies, mode, skills, extensions and "run first" skills.
3. You approve in one of two ways: press **Launch** on the card, or say "go ahead", "build it" or similar, which makes the agent call `launch_plan`.
4. The first Launch writes a feature brief and creates the feature root, its feature branch and the planned nodes. The Improve thread shows a link to the feature root.
5. Each node runs. When a node goes Done or Needs you, its summary posts into the Improve thread, and the driver runs once. It proposes the next wave, waits, or asks you.
6. When the driver judges the feature complete, it proposes **Feature complete**. You confirm, the driver writes a final summary, and the feature root offers **Merge into base**.
7. You press Merge, or ask the feature HEAD to merge, which calls `merge_feature`. After a successful merge the root offers **Clean up** and **Keep**.

### F3. Skills and extensions

1. `/settings` has a **Global** tab and a **Project** tab. Each lists detected skills and extensions with on/off switches. Project switches override Global ones.
2. Extensions are off until switched on. Switching one on for the first time runs the recorder (FR-E3) and shows its support level.
3. In any composer, typing `/` lists the enabled skills. Picking one inserts it, the way `/skill:name` works in pi.

### F4. Remove a project

⋯ → Project settings → **Remove project**. Remove is refused while live work exists (FR-P6). Otherwise the project is hidden and its data kept. Adding the same path again restores it.

## 5. Functional requirements

### 5.1 Projects (P)

- **FR-P1** A project record has `id` (generated), `path` (absolute, realpath, unique among non-removed projects), `name`, `baseBranch`, `createdAt`, `removedAt?` and `settings` (FR-P8).
- **FR-P2** Adding a project validates `path` with the FR-1 rules of the base spec (git repo, readable). It refuses a path inside another project's path or a canopy worktree (`.pi/git-worktrees/` or the canopy worktree dir).
- **FR-P3** Every root gets `projectId`, and a root's `repoPath` must equal its project's `path`. Creating a root outside the active project is refused.
- **FR-P4** Routes are scoped: `/p/:projectId/{next,graph,tracker,chats,improve,settings}` and `/p/:projectId/r/:rootId/t/:threadId`. `/` redirects to the last project used on this device, or to Add project when none exist. API list endpoints and sync topics take `projectId`. Thread and root routes check that the thread belongs to the project in the URL, and redirect if not.
- **FR-P5** Nav badges (Next, Chats, Improve) count only the active project. The switcher shows, for every other project, a dot and the count of threads that need you.
- **FR-P6** Remove is refused while any thread of the project is running, queued, waiting on a merge conflict, or while a driver of the project is awake. The refusal lists those threads and offers **Stop all**, which aborts runs and drops queued builds.
- **FR-P7** Remove sets `removedAt` and tombstones every root of the project, which hides them everywhere. Worktrees and branches stay. Adding the same realpath again clears `removedAt` and the tombstones and restores the project with its old id and settings.
- **FR-P8** Project settings: `name`, `baseBranch`, default model, default mode, `buildLimit` (optional, ≤ the global cap), skill switches, extension switches, `driverWaveCap` (default 5). They are stored server-side only, at `~/.config/pi-canopy/projects/<id>.json`. The repo is never written.
- **FR-P9** Global settings: global build cap (default 2, the base spec's queue size), default model and mode, skill and extension switches, browse roots. They are stored in `~/.config/pi-canopy/config.json`.
- **FR-P10** The folder browser and autocomplete list only directories under the browse roots. Each entry says whether it is a git repo. Symlinks are resolved before the browse-roots check.

### 5.2 Build queue (Q)

- **FR-Q1** One global cap limits how many build runs execute at once, across all projects. Overrides the base spec's single queue size.
- **FR-Q2** A project may set a lower `buildLimit`. A queued build starts only when both the global cap and its project's limit have a free slot. Order stays FIFO per project. Across projects, the oldest waiting build whose project has a free slot starts first.
- **FR-Q3** The menu Queue row shows the active project's running/queued counts and the global total.

### 5.3 Improve and feature drivers (I)

Overrides W13.2 (Build/Discuss at Start), W13.4 (quests as side quests that build pi-canopy) and W13.6 (single self-improve root).

- **FR-I1** Each project has one Improve root, created on the first Start. Its `repoPath` is the project path and its base branch is the project's base branch.
- **FR-I2** Start creates a Discuss thread (the driver) in the Improve root from the typed text and attached images. The driver is a standalone discussion: it branches from the Improve HEAD's anchor entry but joins no fork group (`forkGroupId: null`), so the HEAD never shows `Waiting` and gets no `[Fork settled]` turn. The Improve root never appears in the Graph; a graph URL for it redirects to the Improve chat. Legacy groups on the Improve HEAD settle silently.
- **FR-I3** Driver prompts list every skill and extension enabled for the project, with name and description (FR-S5). They also carry the feature-driver instructions: discuss until the feature is clear, then propose; never launch without approval.
- **FR-I4** `propose_threads` in a driver writes a pending plan (W12 plan store). Each node has: `key`, `title`, `brief`, `mode` (discuss or build), `parent` (`head`, an existing thread id in the feature root, or the key of a node earlier in the same plan), `dependsOn` (keys or thread ids), `skills[]`, `runFirst[]` (a subset of `skills`), and `extensions[]`. Unknown skill or extension names, unknown parents, and dependency cycles are rejected with a message that names the bad entry. The plan card renders the tree.
- **FR-I5** `launch_plan({ planId })` is a driver-only tool. It succeeds only when the plan is pending and the thread has a user message after the `propose_threads` call that created the plan. Otherwise it fails with a message telling the agent to ask for approval. It launches exactly what the card's Launch launches.
- **FR-I6** First Launch from a driver:
  1. The driver writes a feature brief with `write_summary` (goal, decisions, constraints, plan). The run waits for it.
  2. A feature root is created in the project, with `featureOf: <driverThreadId>` and the slug from the brief title. Its HEAD's first entry is the brief.
  3. Branch `canopy/feat-<slug>` is created from the project's base branch. The root's base for every build node is that branch.
  4. The plan's nodes are created under their parents in the feature root.
  5. The driver records `featureRootId`, and the Improve thread shows a link to it.
  Launch is idempotent per plan id: a retry returns the existing root and nodes and creates nothing.
- **FR-I7** Later Launches from the same driver add their nodes to the existing feature root. Each launch increments the driver's wave count.
- **FR-I8** When a feature-root node goes Done or Needs you, a summary entry posts into its driver: the node's W6 summary, or its Needs-you reason. The driver then runs one turn, unless a turn is already running or queued (then the entry waits for it). Several events that arrive while the driver is busy are batched into one turn.
- **FR-I9** In a feature root, fork groups whose parent is the HEAD skip the W6.4 synthesis turn; the driver gets the summaries instead. Groups deeper in the tree keep W6.4.
- **FR-I10** When the wave count reaches `driverWaveCap`, `propose_threads` still works but auto-wake (FR-I8) stops. The driver must ask you before it continues. Your next message resets the count.
- **FR-I11** **Feature complete**: the driver calls `propose_complete`, which shows a confirm card. On confirm the driver writes a final summary (what shipped, commits per branch, open questions) and goes Done. The feature root shows the summary and the **Merge into base** action.
- **FR-I12** Improve list rows show title, driver status and, once launched, `<done>/<total> nodes done · <n> need you`, plus a link to the feature root graph.
- **FR-I13** Deleting the driver while its feature root has live work is refused, with the same rule as FR-P6.

### 5.4 Feature branch, merge and cleanup (M)

Overrides base spec §12.4 for feature roots only: build nodes start from the feature branch, not from base.

- **FR-M1** A build node in a feature root starts its worktree from `canopy/feat-<slug>`, plus its dependencies merged in (the existing stacked rule).
- **FR-M2** When a build node goes Done, its branch merges into the feature branch (`--no-ff`) in a canopy-owned integration worktree for the feature. On conflict the integration worktree stays mid-merge, and the node goes Needs you with "Let agent resolve" and "I resolved it" (the §12.4 flow, run against the integration worktree).
- **FR-M3** **Merge into base** (button, or the `merge_feature` tool on the feature HEAD) merges `canopy/feat-<slug>` into the project's base branch:
  - If the base branch is checked out in the project path, the merge runs there, and only when `git status --porcelain` is empty. Otherwise it refuses with `Main checkout has uncommitted changes: <files>`.
  - If the base branch is checked out in another worktree that is not the project path, it refuses and names the worktree.
  - If the base branch is not checked out anywhere, the merge runs in a temporary worktree, which is then removed.
  - On conflict, the merge is aborted, the checkout is left as it was, and the root shows the conflicting files with "Resolve in a build thread", which creates a build node from the feature branch with the conflict brief.
  - Nothing is pushed.
- **FR-M4** After a successful merge the root offers **Clean up** and **Keep**. Clean up removes every worktree of the feature (nodes and integration) and deletes every `canopy/*` branch of the feature that is merged into base, with `git branch -d`, never `-D`. Branches that are not merged are listed and kept. The `cleanup_feature` tool on the feature HEAD does the same. Keep only hides the offer.
- **FR-M5** The feature HEAD stays read-only. Its only write tools are `merge_feature` and `cleanup_feature`. Both are idempotent: a merge already done reports "already merged", and cleanup of removed items skips them.

### 5.5 Skills (S)

- **FR-S1** Detection scans, in order: `~/.pi/agent/skills`, `~/.agents/skills`, `<project>/.agents/skills` and `<project>/.pi/skills`. A skill is a direct child folder with a `SKILL.md` whose frontmatter has `name` and `description`. A project skill shadows a global one with the same name. Duplicates within one scope keep the first and report the rest in Settings.
- **FR-S2** On/off switches live only in canopy config (FR-P8, FR-P9). Default: global skills on, project skills on. A project switch overrides the global switch for that project.
- **FR-S3** Every thread's prompt has a `skills` section that lists its enabled skills (name, description, absolute `SKILL.md` path), the way the pi CLI does. The agent reads a skill with the read tool when it needs it. The section is rendered from a snapshot taken when the run starts, so it stays byte-stable within a run.
- **FR-S4** Skills picked for a thread (FR-I4) are inlined in a `thread_skills` section, in pick order, up to 24 KB in total. Picks past the budget are listed as `REQUIRED: read <path> before you start`.
- **FR-S5** `runFirst` skills are prepended to the thread's first user turn, before the brief, as pi's `/skill:name` would. They are not repeated in `thread_skills`.
- **FR-S6** In any composer, `/` at the start of the text opens a skill picker. Picking a skill inserts the skill text at the start of the message, the same way FR-S5 does. The picker shows only skills enabled for the thread's project.
- **FR-S7** A skill that disappears from disk is shown as missing in Settings. Threads that picked it get a system entry and run without it.

### 5.6 Extensions (E)

- **FR-E1** Detection lists `.ts` and `.js` files and folders with an `index.ts` in `~/.pi/agent/extensions` and `<project>/.pi/extensions`, and the pi packages that pi's `settings.json` names. Detection never runs extension code.
- **FR-E2** Extensions are off by default, globally and per project. Switches live only in canopy config.
- **FR-E3** Enabling an extension for the first time (or after its file changes, judged by mtime and size) runs its factory once against a recording API. The recorder fires no events and makes no tool calls. It stores what the extension registered and classifies it:
  - **supported**: uses only mapped APIs (FR-E5).
  - **partial**: also uses skipped APIs (FR-E6).
  - **unsupported**: the factory throws, or it registers nothing that is mapped.
  Settings shows the level and the list of skipped calls.
- **FR-E4** Extensions load with jiti. `@earendil-works/pi-coding-agent` is a server dependency pinned to the installed pi version (1.6.0 today), so runtime imports such as `createBashTool` and `DynamicBorder` resolve.
- **FR-E5** Mapped APIs, onto pi-durable:
  - `registerTool` → a harness tool.
  - `before_agent_start` → a prompt section, or the system prompt addition.
  - `context` → `beforeRequest`.
  - `tool_call` → `beforeTool`.
  - `tool_result` → `afterTool`.
  - `session_start`, `session_shutdown` → instance create and dispose.
- **FR-E6** Skipped APIs are no-ops with a one-time log line per extension: `registerCommand`, `registerShortcut`, `registerMessageRenderer`, `ctx.ui.*` rendering. `ctx.ui.confirm` and `ctx.ui.select` resolve to "denied" or "cancelled", so a guard extension blocks instead of hanging.
- **FR-E7** Each thread that enables an extension gets its own instance (factory called once per thread). An instance is disposed when its thread has been idle for 10 minutes, or the server stops. It is created again on the next run.
- **FR-E8** The extension set of a thread is fixed when the thread is created: the project's enabled set plus its FR-I4 picks (which must be enabled for the project). Changing project switches affects only new threads. Settings states this.
- **FR-E9** An extension tool call that was in flight at a crash resumes with the result "Interrupted by a server restart; the tool may have partly run." The agent decides whether to retry.
- **FR-E10** An extension that throws in a hook is disabled for that thread for the rest of the run, with a system entry naming it. The run continues.

### 5.7 Menu and settings (U)

- **FR-U1** The ⋯ menu is a popover with a status card and an action list, modelled on the reference screenshot (`/Users/rielj/.tmp/pi-clipboard-af53774d-4f08-4651-ab85-df442f7e9b27.png`):
  - Header: "pi-canopy", with a `dev` or `prod` chip from the server build.
  - Status card rows: **Project** (name ▾, opens the switcher), **Server** (● Connected / Reconnecting / Offline, from the sync socket), **Runs** (● n running, or Idle), **Queue** (project queued · global running/cap), **Version** (short server commit), **Model** (project default model).
  - Actions, each with icon, title and subtitle: **Switch project** (`<name> · <branch> · <sha>`), **Project settings** (model, skills, extensions; its Project config section holds the raw JSON editor), **Archived chats**. Add project lives at the bottom of the Switch project list.
- **FR-U2** At 390 px the menu is full-width below the top bar. At 1440 px it is a 360 px popover anchored to ⋯. Nothing overflows sideways, and it closes on Escape and outside tap.
- **FR-U3** `/p/:id/settings` has Project and Global tabs, with sections General, Skills, Extensions and Danger zone (Remove project). The Project tab's **Project config** section is the raw JSON editor, which is validated with the settings schema before save.
- **FR-U4** The switcher lists projects sorted by last use, with "needs you" dots (FR-P5), and has **Add project** at the bottom.

## 6. States, data and interfaces

### 6.1 Data

- `ProjectSchema` (shared): `{ id, path, name, baseBranch, createdAt, removedAt?, lastUsedAt }`. Projects are stored in a session singleton doc `canopy.projects` (same pattern as `PlanIndex`, `packages/server/src/features/plans/plan-docs.ts`). Settings are stored in the per-project JSON file (FR-P8).
- `ThreadDoc` (`packages/shared/src/features/threads/thread-doc.ts`) gains, on heads: `projectId`, `featureOf?` (driver thread id), `featureBranch?`, `mergeState?` (`none | merged | conflict`), `cleanup?` (`offered | done | kept`).
- `ThreadDoc` gains, on drivers: `featureRootId?`, `waves`, `autoWake` (boolean). On every thread: `skills: { picked: string[], runFirst: string[] }` and `extensions: string[]`.
- `PlanSchema` node: add `parent`, `skills`, `runFirst` and `extensions` (FR-I4).
- `SkillView`: `{ name, description, path, scope: "global" | "project", enabled, missing }`. `ExtensionView`: `{ id, path, source, enabled, level, skipped: string[] }`.

### 6.2 Server interfaces

- `GET/POST /projects`, `PATCH /projects/:id`, `DELETE /projects/:id` (remove; 409 with the live list), `POST /projects/:id/stop-all`.
- `GET /fs/browse?path=` (directories under browse roots, with an `isGit` flag) and `POST /fs/git-init`.
- `GET /projects/:id/skills`, `GET /projects/:id/extensions`, `PUT /projects/:id/settings`, `GET/PUT /settings` (global).
- `POST /projects/:id/improve` replaces `POST /improve`.
- `POST /roots/:id/merge-feature` and `POST /roots/:id/cleanup` (with `keep: true` for Keep).
- Tools: `launch_plan`, `propose_complete` (drivers); `merge_feature`, `cleanup_feature` (feature HEADs); `propose_threads` extended (FR-I4).
- Sync topics take `projectId`. The all-roots graph topic becomes per-project. A small `projects` topic carries the per-project "needs you" counts for the switcher.

### 6.3 Driver states

`discussing` → (plan pending) → `launched (wave n)` → wakes per FR-I8 → (`propose_complete` confirmed) → `Done`. After that, the feature root's `mergeState` moves `none` → `merged` (or `conflict` → `none` after resolve), and `cleanup` moves `offered` → `done` or `kept`.

## 7. Architecture and implementation constraints

- Feature folders per the repo AGENTS.md:
  - server: `features/projects/`, `features/skills/`, `features/extensions/` (with `adapter/` and `recorder/` sub-folders), `features/improve/` grows `driver/`, `features/features-root/` for merge and cleanup.
  - web: `features/projects/`, `features/settings/`, `features/app-menu/`, and `features/chat/composer/` gains the `/` picker.
  - No barrels.
- **Libraries:** jiti 2.7.0 (268 M weekly downloads, last release 2026-05) for loading extensions, as pi itself does. Frontmatter is parsed with the parser already listed in `.plans/libraries.md`, or `gray-matter` if none is listed (check and record). The menu uses shadcn Popover.
- **Prompt cache:** the skills section and extension sections render from per-run snapshots, so the system prompt stays byte-stable within a run (context-economy-port skill). Section keys match `/^[a-z][a-z0-9_-]*$/`.
- **Context economy:** context-economy stays first in extension order. Adapted pi extensions run after it.
- **Durability:** all new documents follow the pi-durable skill: replay-safe ids (`plan-<taskId>`, feature root id derived from the plan id), and commits through `exclusive` queues like `plan-store.ts`.
- **Git:** every git call goes through the existing git helper with its timeout. Merges never use `--force`, branch deletes never use `-D`, and nothing pushes.

## 8. Failure handling and observability

- Every refusal (remove, merge, launch) returns a message that names the blocking item and the next action.
- Extension recorder results, hook errors and skipped API calls are logged per extension id and shown in Settings.
- Driver auto-wake writes a system entry per wake (`Woke for: <node> Done`), so the transcript explains each run.
- A git timeout during merge or cleanup leaves state unchanged and reports "git timed out; nothing changed".
- A missing project path at boot marks the project "path missing" in the switcher. Its roots are read-only until the path is back or the project is removed.

## 9. Security, privacy and accessibility

- Extensions run in the server process with your user's rights. They are opt-in only (FR-E2), and Settings warns about this on first enable.
- The folder browser is limited to browse roots after realpath (FR-P10). The server never returns file contents through `/fs/browse`.
- Project and global config files contain no secrets. Credentials stay where the base spec keeps them.
- The menu, switcher and settings follow the base spec's accessibility rules: keyboard reachable, visible focus, `aria-expanded` on the Project row, and status dots with text labels (not colour alone).

## 10. Migration and rollout

- No data migration (§2 non-goals). On first boot with no projects, `/` opens Add project.
- The W13 `improve.repoPath` config key and the self-improve root are removed. To improve pi-canopy itself, add its checkout as a project.
- Suggested slice order, each one shippable:
  1. Projects: data, API, routes, switcher and menu (P, U1–U2, U4).
  2. Build queue caps (Q).
  3. Skills: detection, settings, prompt list, `/` picker (S1–S3, S6–S7, U3).
  4. Improve per project, drivers, `launch_plan`, feature root, waves (I).
  5. Feature branch, merge, cleanup (M).
  6. Thread skills: inline, run first, picks in plans (S4–S5).
  7. Extensions: detection, recorder, adapter, per-thread instances (E).

## 11. Test plan and acceptance criteria

- **AC-P1** Add two projects with different paths. Each shows only its own roots in Graph, Tracker, Chats, Next and Improve. Switching changes the URL and the views. A thread URL from project A opened under `/p/B/` redirects to A.
- **AC-P2** Adding a path that is not a git repo is refused. Adding an empty folder offers git init and then succeeds. Adding a path inside another project is refused.
- **AC-P3** Remove with a running build is refused and lists it. After Stop all, remove succeeds and the project disappears. Re-adding the same path restores its roots.
- **AC-P4** Badges count only the active project. A Needs-you thread in another project shows a dot and count on its switcher row.
- **AC-Q1** With global cap 2 and project A limit 1, two queued builds in A run one at a time, while a build in B can run beside A's.
- **AC-I1** Start in project A creates a Discuss driver in A's Improve root. A `propose_threads` call with skills and parents renders a tree plan card. Unknown skill names are rejected.
- **AC-I2** `launch_plan` with no user message after the proposal fails. After "go ahead" it succeeds. A retried launch creates nothing new (crash test, like `runs/propose-crash.test.ts`).
- **AC-I3** First Launch creates one feature root whose HEAD starts with the brief, branch `canopy/feat-<slug>` from base, and the planned nodes under their parents.
- **AC-I4** A node going Done posts its summary into the driver and wakes it once. Two nodes finishing while the driver runs produce one more turn. At the wave cap the driver does not auto-wake.
- **AC-M1** A Done build node merges into the feature branch. A conflicting node goes Needs you with the resolve actions.
- **AC-M2** Merge into base refuses on a dirty main checkout and names the files. On a clean checkout it merges. Cleanup removes the worktrees and merged branches with `-d`, and keeps unmerged ones.
- **AC-S1** A thread prompt lists global and project skills, and a disabled skill is absent. A picked skill is inlined, a `runFirst` skill prefixes turn one, and picks over 24 KB are listed as REQUIRED.
- **AC-S2** Typing `/` in a composer lists enabled skills, and picking one inserts its text.
- **AC-E1** Enabling a supported extension (for example a small fixture that registers one tool and a `tool_call` hook) shows "supported". The agent can call its tool, and the hook can block a call. A disabled extension's tool is absent.
- **AC-E2** A fixture using `registerCommand` shows "partial" and still loads its tools. A fixture whose factory throws shows "unsupported".
- **AC-E3** Two threads using the same stateful fixture extension do not share state.
- **AC-U1** Menu screenshots at 390 and 1440 px match the reference layout: header with dev chip, status card rows, then the action list. Project switching and Project settings work from it. No horizontal overflow.
- **AC-ALL** `just check` passes, and the verify journey has a new `projects` journey covering add, switch and remove.

## 12. Open questions

- **OQ1** Integration worktree location for FR-M2: same parent dir as node worktrees, or a fixed `<project>/.pi/git-worktrees/feat-<slug>`? Recommendation: the canopy worktree dir, named `feat-<slug>-integration`.
- **OQ2** Which pi packages from `settings.json` should be detected? Packages can bundle both skills and extensions. Recommendation: detect both kinds from each listed package.
- **OQ3** Idle timeout for extension instances (FR-E7) is set at 10 minutes as a starting value. Tune after measuring memory.
- **OQ4** Whether skill text inserted by the `/` picker shows in the transcript in full or collapsed. Recommendation: collapsed chip with the skill name, expandable.
