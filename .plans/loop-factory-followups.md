# Loop factory follow-ups

Open findings from the loop factory build agents (spec: `loop-factory-spec.md`). Each entry names what is wrong, where, which agent found it, and a suggested fix. Fixed findings are listed at the end so nobody reopens them.

Status values: **open** (nobody owns it), **assigned** (a running agent's brief covers it).

## Drivers and Improve

| ID | Finding | Where | Found by | Suggested fix | Status |
|---|---|---|---|---|---|
| F1 | `launch_plan` treats any user message after the proposal as approval, including "no". | `server/src/features/improve/driver/driver-tools.ts` (`approvedAfter`) | lf-driver-tools | Tell the driver in its `feature_driver` prompt section to call `launch_plan` only after a clear yes. If that is not enough, add an explicit Approve action on the plan card. | fixed (`6766e84`, `isClearApproval`; conservative, refuses any hold word) |
| F2 | The completion turn uses the generic `write_summary`, so the summary does not list commits per branch or open questions. | `server/src/features/threads/lifecycle/` | lf-driver-tools | Give driver completion its own prompt: what shipped, commits per branch, open questions. | fixed (`2359896`) |
| F3 | The default feature brief is built from the driver's title, summary and node list, not written by the model. | `feature-roots/launch/feature-launch.ts` (`planBrief`) | lf-feature-launch | Pass a `writeBrief` that runs `write_summary`, or have `launch_plan` pass `brief`. | fixed (`55e54cc`): `launch_plan` takes an optional `brief`; first launch only |
| F4 | A driver's own skills and extensions are not fixed when the driver is created, because `branches.sideQuest` has no field for them (FR-E8). Extensions get fixed at the first run instead. | `threads/forks/branches.ts`, `improve/start.ts` | lf-driver-start | Add `skills` and `extensions` to the side-quest input and set them in `improve/start.ts`. | fixed (`d7b72bb`, wired in FU.wire) |
| F5 | The driver prompt lists extensions by id only, because detected extensions have no description. | `improve/driver/driver.ts` | lf-driver-start | Read a description from the extension's package `description` or the file's header comment during detection. | fixed (`326eda9`) |
| F6 | The old `/improve` routes still read `improve.repoPath`. | `server/src/features/improve/feature.ts`, `web/src/features/improve/queries.ts` | lf-driver-start, lf-scope-web | Switch the web to `POST /projects/:id/improve`, scope the Improve lists by project, then delete the old routes and the config key. | fixed (`b374638`) |
| F8 | `DELETE /threads/:driverId` returned 404 when the driver middleware was removed in a test. The threads delete route may not reach driver threads. | `threads/feature.ts` delete route | lf-wire-1 | Reproduce in `app/run-server.test.ts` without `createDriverFeature`, then trace the route. | closed: thread delete does not exist yet; guard sits in front of the future route |
| F9 | The `LaunchPlanResult` falls back to `rootId` when `featureRootId` is unset, and reports `wave` as `max(1, waves)`. | `improve/driver/driver-tools.ts` | lf-driver-tools | Check both values against `countWave` once wake lands; remove the fallback if every driver plan now gets a feature root. | fixed (`347bcd2`) |

## Feature branches and merge

| ID | Finding | Where | Found by | Suggested fix | Status |
|---|---|---|---|---|---|
| F43 | FR-I9 (no synthesis turn for HEAD-level groups) detects a feature root by `featureBranch` on the HEAD row, not `featureOf`. | `threads/lifecycle/lifecycle.ts:267` | lf-driver-wake | Use one predicate (`isFeatureRoot`) for both fields, shared by views, merge and lifecycle. | fixed (`7dba274`, `isFeatureRoot`) |
| F44 | At boot, every driver with `featureRootId` reads awake (blocks delete) until its first wake check runs. | `improve/driver/driver-wake.ts` | lf-driver-wake | Start with `pending` read from the stored marks instead of assuming awake. | fixed (`347bcd2`) |
| F45 | Feature root sample data shows in the dev mock only with `?feature=sample`; the Improve sample needs `?improve=sample`. `just mock` shows neither by default. | `web/src/mocks/browser.ts` | lf-feature-root-web, orchestrator | One `?sample=loop` switch, or a mock landing page that links each scenario. | fixed (`b74193d`): samples on by default in the dev mock |
| F46 | "I resolved it" has no success message; only the Needs you badge clearing tells the user it worked. Confirm feature complete shows Done only after a refetch. | `web/src/features/feature-roots/resolve-integration.tsx`, `improve/feature-complete-card.tsx` | lf-feature-root-web, lf-improve-web | A success toast for both, or an optimistic update. | fixed (`ed59325` confirm, `531ae34` resolve toast) |
| F47 | The wrong-project redirect runs in an effect after the full root list loads, so the wrong project shows briefly before it moves. | `web/src/features/feature-roots/wrong-project-redirect.ts` | lf-feature-root-web | Redirect from the route loader, or hide the page until the root's project is known. | fixed (`ed59325`): page held until the root's project is known |
| F48 | A plan card's thread-parent title comes from the live graph store, so outside a root route it reads "another thread". That path has no unit test. | `web/src/features/plans/plan-card.tsx` | lf-improve-web | Send the parent title in the plan document itself. | fixed (`e499e91`): server stores the parent title from the projection |
| F49 | New threads start on the pi CLI default model only (`threadDefaults` in `runs/feature.ts:164`). The project and global default model never reach runs, while `/status` now names the project model. | `server/src/features/runs/feature.ts` | fu-status | `threadDefaults` resolves `effectiveDefaultModel({ global, project })` for the thread's project, falling back to `modelConfig.defaultModel`. | fixed (`3c05cdd`): thread → root → project → global → pi CLI, via `app/default-models.ts` snapshot cache |
| F50 | `NODE_ENV=production` makes better-auth log once that it can't find the client IP and falls back to one shared rate-limit bucket. | `server/src/features/auth/create-auth.ts` | fu-status | Set `advanced.ipAddress` (or `rateLimit`) for the single-user loopback server. | fixed (`8a2b776`, `9b079bd`): better-auth rate limit off; no client-IP warning in production |
| F51 | `useProjectSettings` in `web/src/features/projects/queries.ts:78` has no callers left. | `web/src/features/projects/queries.ts` | fu-status | Delete it. | fixed (`ed697d6`) |
| F52 | Edit plan drops each branch's `parent`, `skills`, `runFirst` and `extensions`: `draftFromBranches` does not copy them and `toInput` does not add them back. The plan update route is unchecked. | `web/src/features/plans/plan-draft.ts:21-34`, server plan update route | fu2-plans | Carry the fields through the draft; test that save keeps them. | open |
| F53 | The default-model cache reloads only when the projects service reports a change, so a hand edit to `canopy.json` or a project settings file is missed until the next save. Tag-route rows, the autoComplete check and the build-runs `settings` read don't wait for the reload, so right after a save they can briefly show the old model. | `server/src/app/default-models.ts`, `threads/feature.ts` | fu2-model | Watch the settings files, or accept (build limits share the gap). | open |
| F54 | `/skill:` polish: the transcript outline shows the raw `/skill:tdd …` text; selecting the chip copies "skill tdd", not `/skill:tdd`; the picker opens only when the whole draft is `/word`. | `web/src/features/chat/content/skill-ref.tsx`, outline, `composer/skill-picker.tsx` | fu2-skill-ref | Outline and copy use the raw ref; open the picker on `/` after whitespace. | open |
| F55 | A refused merge lists the files twice: the server message names them and the new list repeats them. | `server` merge refusal message, `web/.../feature-root-details.tsx` | fu2-small | Drop the names from the server message when `details.files` is sent. | open |
| F56 | When `SKILL.md` or a skill's switch changes between runs, older `/skill:` messages expand again from the new run's snapshot: one prompt-cache miss from the oldest such message on. Stable inside a run. | `server/src/features/skills/section.ts` | fu2-skill-ref | Accept, or freeze each message's expansion at send. | accepted |
| F10 | Integration conflicts offer only "I resolved it". "Let agent resolve" is missing, because the build-runs conflict flow keeps its state private in `runs/`. | `feature-roots/merge/feature-merge.ts`, `runs/build-runs.ts:420,733` | lf-feature-merge | Add a launch path in `runs/` that starts an agent in the integration worktree, using `integrationConflict(nodeId)` for the path and files. | fixed (`8aeb47a`, `531ae34`): runs on the node's own conversation in the integration worktree |
| F11 | Integration conflicts are held in memory. After a restart, a worktree left mid-merge reports the conflict again, so Needs you comes back. | `feature-roots/merge/feature-merge.ts` | lf-feature-merge | Store the conflict on the thread doc, or accept the rescan and test it. | fixed (`7dba274`): notice only on a fresh conflict; restart rescans git |
| F12 | Any git spawn failure is reported as "git timed out; nothing changed". | `feature-roots/merge/feature-git.ts` | lf-feature-merge | Report spawn errors with their own message. | fixed (`7dba274`) |
| F13 | The merge-feature and cleanup routes and the `merge_feature` / `cleanup_feature` tools have no HTTP or tool-execution tests. Only the merge route is reached once through the real server. | `feature-roots/merge/feature.ts` | lf-feature-merge | Add real-server tests for both routes (refused 409, not a feature root 404, git failure 500) and for both tools. | fixed (`7dba274`, `feature-routes.test.ts`) |
| F40 | The graph topic uses its own builder (`GraphNode`), so graph nodes do not carry `projectId`, `feature`, `driver` or `pendingCompletion`. Only `ChatListItem` and `RootSummary` routes do. | `server/src/features/threads/views/views.ts`, `sync/graph.ts` | lf-feature-views | Add the fields to `GraphNode` if the graph needs them. | open |
| F41 | `featureProgress` walks every projected thread once per driver row. | `threads/views/views.ts` | lf-feature-views | Index nodes by feature root if driver lists grow. | fixed (`aeb8126`): `rowIndex` builds driver progress once per list |
| F42 | The resolve-integration 409 gives the unmerged files only in the message text, because `apiErrorResponse` has no structured data field. | `feature-roots/merge/feature.ts` | lf-feature-views | Add an optional `details` field to the error response. | fixed (server earlier, web `bf87d8d`): files listed under the refusal |
| F14 | Launch appends a hidden `canopy.feature_node_anchor` entry to a parent node that has no entries yet, so a child can branch from it. The web ignores that entry kind, but any UI that lists raw entry kinds will show it. | `feature-roots/launch/feature-launch.ts` (`anchorParent`) | lf-feature-launch | Keep it, or let `addBranch` accept an empty parent and delete the anchor. | kept on purpose (`ff93f41`): `ForkGroup.anchorEntryId` must be a real entry id for Retry Split |

## Skills and extensions

| ID | Finding | Where | Found by | Suggested fix | Status |
|---|---|---|---|---|---|
| F15 | After a failed or aborted run, the thread's next run reuses that run's cached skill list, because Durable runs no `afterRun` for those runs. A restart clears it. | `server/src/features/skills/section.ts` | lf-skills-server | Drop the snapshot from the same place that now calls the extensions' `runEnded` after every run. | fixed (`f8d4333`, wired in FU.wire) |
| F16 | The server remembers which skills it saw only in memory, so a skill deleted while the server is down never shows as missing. | `server/src/features/skills/` | lf-skills-server | Persist the last-seen skill list, or compare thread picks against disk on startup. | fixed (`8a56fc7`): `<dataDir>/skills-last-seen.json`, never pruned |
| F17 | The missing-skill notice fires once per skill per thread; the brief said once per run. | `skills/send-skills.ts` | lf-skills-thread | Decided (user, 2026-11-24): keep once per skill per thread. | closed (kept) |
| F18 | A skill picked for a thread still loads after it is switched off in settings. Only a skill gone from disk counts as missing. | `skills/section.ts` | lf-skills-server | Decided (user): the switch wins; a switched-off pick stops loading and shows its own notice once per thread. | fixed (`c7b4bd1`); a send with both missing and switched-off skills shares one notice (one submit per commit) |
| F19 | The tool catalog is built once at server start. Tools from an extension or project added afterwards fail with "Tool X is not available" until a restart. Hooks and prompt sections work right away. | `extensions/catalog.ts`, `extensions/feature.ts` | lf-ext-instances, lf-ext-wire | Show "restart to load tools" in Settings when an enabled extension has tools not in the catalog. | fixed (`810d24a`): Settings says "Restart the server to load its tools." |
| F20 | Every thread sees every extension's tool names. Calling one from an extension the thread has not enabled fails at call time. | `extensions/instances/instances.ts` | lf-ext-instances | Leave as is unless pi-durable gains per-conversation tool lists. | open (limit) |
| F21 | Extension tools cannot stream progress; only the final result arrives. | `extensions/adapter/adapt.ts` | lf-ext-adapter | Needs a streaming path in pi-durable tools. | open (limit) |
| F22 | `before_agent_start` gets an empty prompt, because the section is built before the user's message is known. | `extensions/adapter/adapt.ts` | lf-ext-adapter | Pass the pending user input if pi-durable exposes it to `beforeRequest`. | open (limit) |
| F23 | ES module extensions load through a wrapper with a unique query string. Files they import are still shared between threads, and each instance stays in memory until the server stops. | `extensions/instances/instances.ts` | lf-ext-instances | Measure memory with many threads; evict old module copies if it grows. | open: dropped by fu-ext for context budget |
| F24 | If a run starts while an idle instance is shutting down, the new instance's start event can fire before the old one's shutdown event finishes. No test covers it. | `extensions/instances/instances.ts` | lf-ext-instances | Await the pending shutdown before starting a new instance, with a test. | fixed (`9f01748`) |
| F25 | The abort test proves `runEnded` is reached after an abort, but not that the instance idle timer starts. | `extensions/feature.test.ts` | lf-ext-wire | Add an assertion on the idle timer with fake timers. | fixed (`9f01748`) |
| F26 | The `/` picker inserts the skill's `SKILL.md` path, not its text, because no route reads files outside the project. Thread picks inline the text on the server. | `web/src/features/chat/composer/skill-picker.tsx` | lf-skills-web | Decided (user): insert a `/skill:name` block; the server inlines the text at send, like thread picks. | fixed (`4a74cc6`, `bdb3f14`, notice wired in FU2.3 messages.ts): `/skill:name` inlined for the model only, chip in chat |

## Projects

| ID | Finding | Where | Found by | Suggested fix | Status |
|---|---|---|---|---|---|
| F27 | A thread opened under the wrong project does not redirect to its own (AC-P1), because root and chat rows carry no `projectId`. | shared views, `web/src/app/` | lf-settings-web, lf-shell-finish | Add `projectId` to rows, then redirect in the web. | assigned (lf-feature-views, then Improve web slice) |
| F28 | Roots created before projects existed have no project. They show only in unscoped lists and count toward no project's needs-you number. | `server/src/features/projects/` | lf-projects-scope | Write a migration that assigns each root to the project whose path contains its repo path. | fixed (`81379de`) |
| F29 | Adding the first project from a legacy path skips the setup step, because the redirect closes the dialog first. The user still lands in the project. | `web/src/features/projects/` Add project dialog | lf-shell-finish | Redirect after the setup step closes. | fixed (`88c2b55`) |
| F30 | `gitInit` creates missing parent folders, but the contract comment says the folder already exists. | `shared/src/features/api/endpoints.ts`, `projects/` | lf-projects-server | Fix the contract comment. | fixed (`0974907`) |
| F31 | The status card's Model row shows the project model, then the global one, then "Global default". `/status` has no model field. | `web/src/features/app-menu/status-labels.ts` | lf-queue-server, lf-menu-web | Decided (user): add `model` to `/status`. | fixed (`69bf04c`, wired in FU.wire, `run-server-wiring.test.ts`) |
| F32 | `/status` reports `prod` only when `NODE_ENV=production`, and `just start` does not set it. | `justfile`, `server/src/features/status/` | lf-queue-server | Decided (user): `just start` sets `NODE_ENV=production`. | fixed (`4825703`) |

## Web

| ID | Finding | Where | Found by | Suggested fix | Status |
|---|---|---|---|---|---|
| F33 | At 390 px, long skipped-call names in Settings › Extensions wrap mid-word (`registerCo` / `mmand`). | `web/src/features/settings/switches/switch-row.tsx` | lf-skills-web | Wrap at the comma between names, not inside a name. | fixed (`c06b74e`) |
| F34 | The browser mock uses `p-canopy` / `p-ship`; the unit-test settings mock uses `proj-canopy` / `proj-shop`. | `web/src/mocks/` | lf-skills-web | Use one set of ids. | fixed (`0974907`) |
| F35 | The Settings title test picks the first `banner` on the page, so header markup changes can break it. | `web/src/app/app-shell.test.tsx` | lf-menu-web | Select the header by an accessible name. | fixed (`0974907`) |

## Tests and tooling

| ID | Finding | Where | Found by | Suggested fix | Status |
|---|---|---|---|---|---|
| F36 | `layout.bench.test.ts` ("lays out 500 nodes within budget") fails under heavy load (load average 32) and passes alone. | `web/src/features/graph/layout/layout.bench.test.ts` | lf-scope-web | Rerun when the machine is idle. If it still flakes, skip it in `just check` and run it in a perf job. | open: failed under load 30-38 in three agents; passed in the batch `just check` at load 3 |
| F37 | Server socket tests time out at 5 s while several agents run tests; `worktrees.test.ts` takes 6–7 s alone. | `server/src/features/build/worktrees.test.ts` and other socket suites | lf-settings-web, lf-projects-scope | Raise slow suites to 30 s, as `worktrees.test.ts:384` does, or cut their setup time. | fixed (`af83cde`): hooks installed after the git calls, template repo copy; file timeout 30 s |
| F38 | The journey prints a `✗ … none match name 'You Hello from the verify run'` probe line even when every step passes. | `.agents/skills/verify-pi-canopy/scripts/journey.sh` | lf-menu-web, lf-skills-web | Fix the probe in the journey rewrite. | open |
| F39 | Complexity keeps rising in server factories: `createBuildRuns` 128, `createRunsFeature` 59, `createMessageService` 46, `createSkillsFeature` 18 (lint warns over 15). | `runs/build-runs.ts`, `runs/feature.ts`, `runs/messages.ts`, `skills/feature.ts` | lf-queue-server, lf-ext-wire, lf-skills-thread | Split each factory along its options: extensions, skills, builds, sends. | open |

## Fixed since they were found

- Sleeping driver did not block its delete: `isDriverAwake` supplied by lf-driver-wake (`2a940a1`).
- Completion card crowded the chat header at 390 px: moved under the crumbs (`ChatPage` `strip` slot).
- Done node with an integration conflict showed Done instead of Needs you: fixed in `d4be20b`.
- `request_test` ran `setup: null` as a command: fixed in `~/.pi/agent/extensions/subagents/test-coordinator/child.ts` (`optionalArg`); needs `/reload`.
- Web relative evidence path deleted screenshots with the worktree: fixed in `.pi/tasks/lf-w2-web-common.md`.
- Build cap input rendered full width: fixed by lf-skills-web.
- Unused `SettingsSearch` export: used by the `section` search param since lf-menu-web.
- Production wiring for the driver, feature merge, plan launch, run-first skills and the extension notice: done in lf-wire-1 (`0b2286c`).
- Extensions not told about failed or aborted runs: `runEnded` now runs after every run (lf-ext-wire).
