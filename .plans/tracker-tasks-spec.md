# Tracker, tasks and Improve: specification

Status: confirmed with the user on 2026-11-25 (interview and grilling rounds). Reference app: `.plans/research/reference-app.md`. Parent spec: `.plans/pi-canopy-spec.md`.

## 1. Context and problem

pi-canopy has one object: the thread. The Tracker was merged into Chats (commit `b2133f3`) because both listed threads. The reference app (teej_dv's Ship studio) has two objects, and its pages split along them:

- A **task** is a bug or a design question. It exists before anyone works on it and is filed by agents while they chat. Ship's Tracker lists 163 tasks, of which only 4 are taken.
- A **thread** is a conversation with an agent. Chats lists threads.

Without tasks, pi-canopy has no backlog. Work that an agent notices mid-conversation ("this other thing is broken too") is lost unless you start a thread for it right away.

This spec adds tasks as a second object, brings back the Tracker as the task list, slims Chats down to a thread inbox, and connects Improve feature drivers and the Graph to tasks.

## 2. Goals and non-goals

### Goals

- G1. Agents and the user can file tasks. Tasks persist per project, whether or not a thread works on them.
- G2. The Tracker shows a project's open work and what can be picked up next.
- G3. Starting work on a task is one action from the Tracker or the Graph.
- G4. Blockers between tasks are visible in the Tracker and on graph cards, and a blocked task's Build waits.
- G5. Chats becomes a fast inbox for getting back into a conversation.
- G6. Improve rows show where each feature stands.

### Non-goals

- Task files in the project repo (Ship's `tasks/*.md`). Tasks are app data.
- A raw task editor page (Ship's Tasks page, which its author dislikes).
- Tasks in Next. Next stays "threads that need you".
- Manual priority or drag ordering.
- Many-to-many links between tasks and threads. One thread takes at most one task.
- Backfilling tasks for existing threads.

## 3. Users and workflows

One user, on desktop and phone, with agents that file tasks while they work.

- W1. **Agent files a task mid-chat.** The agent calls `file_task`. The reply shows a card, `Filed <title> · Undo`. The task appears in the Tracker as Ready.
- W2. **User files a task.** On the Tracker, + opens the shared composer. The user describes the problem in free text and can attach images. The model writes the title, picks the kind and suggests tags. The task appears as Ready, and the user can edit everything on its sheet.
- W3. **User picks up work.** On the Tracker, the user filters to Ready, opens a task's sheet, reads the body and presses Start. The shared composer opens with the task attached. Send creates a root that takes the task (Taken).
- W4. **Graph root from a task.** In the Graph's + New root dialog, the From tracker tab picks a task. The New root tab with a Task type files a new task on the root's first turn, or finds a matching one, and takes it.
- W5. **Work finishes.** The thread goes Done, and the task goes Done. If the thread is Dropped, the task returns to Ready.
- W6. **Improve.** Start in Improve files no task. The driver takes or files one during the discussion (`search_tasks`, then `take_task` or `file_task` with `take: true`), before its first Launch. An explicit `taskId` on Start is still taken at Start. Bugs and questions the driver finds are filed as their own tasks.

## 4. Functional requirements

### Tasks

- FR-T1. A task belongs to one project and has:
  - an `id`;
  - a `slug`, a kebab-case short id made from the title and unique within the project (a collision appends `-2`, `-3`, …);
  - a `title`: one sentence that states the problem, at most 120 characters;
  - a markdown `body`;
  - a `kind`: `bug`, `question` or `feature`;
  - `tags`: the same tag vocabulary threads use;
  - `blockedBy`: task ids;
  - `takenBy`: a thread id or none;
  - `threads`: the ids of every thread that has ever taken the task;
  - `closed`: `done`, `dropped` or none;
  - `createdAt`, `updatedAt`, and `filedBy` (a thread id, or `user`).
- FR-T2. A task's **state** is derived, never stored, and is checked in this order:
  1. `Dropped` or `Done` if `closed` is set.
  2. `Waiting` if any task in `blockedBy` is not Done.
  3. `Taken` if `takenBy` is set.
  4. `Ready` otherwise.

  `Waiting` is a task state and is unrelated to the thread status `waiting` (an open fork group).
- FR-T3. At most one thread takes a task at a time. Taking an already-taken task fails with a typed error that names the thread holding it.
- FR-T4. When the taking thread's lifecycle becomes `done`, the task gets `closed: done`. When it becomes `dropped`, `takenBy` is cleared and the task returns to Ready (or Waiting). Archiving a thread does not change its task.
- FR-T5. The user can close a task (Done or Dropped) and reopen it from the task sheet. Closing a taken task does not stop its thread. Reopening clears `closed`.
- FR-T6. `blockedBy` links must not form a cycle. A link that would close one is refused with a typed error that names the cycle.
- FR-T7. A task's **unblocks count** is the number of open tasks whose `blockedBy` includes it, directly.
- FR-T8. The user can edit a task's title, body, kind and tags on its sheet, and add or remove blockers there.

### Agent tools

These are registered for every graph thread and Improve driver.

- FR-A1. `search_tasks({ query?, kind?, state? })` returns at most 20 open tasks matching the title, slug, tags or body, with each task's slug, title, kind, state and unblocks count.
- FR-A2. `file_task({ title, body, kind, tags?, blockedBy?, distinct?, reason? })`:
  - Before creating anything, it compares the title against open tasks in the project. On a close match it creates nothing and returns `{ duplicateOf: [matches] }`.
  - With `distinct: true` and a non-empty `reason`, it creates the task anyway and stores the reason in the body footer.
  - On success it returns `{ task }`, and the transcript shows a Filed card (FR-A5).
  - The match uses normalized title similarity; the threshold is fixed in code and covered by tests.
- FR-A3. `link_blocker({ task, blockedBy })` links two tasks by slug, subject to FR-T6. Any thread may call it.
- FR-A4. `update_task({ body?, tags?, kind? })` edits only the task the calling thread has taken. With no taken task, it fails with a typed error.
- FR-A5. A Filed card in the transcript shows the kind, the title (a link that opens the task sheet) and **Undo**:
  - Undo deletes the task when it has never been taken and no task lists it in `blockedBy`.
  - Otherwise, Undo sets `closed: dropped`.
  - The card then shows "Removed" or "Dropped".

### Tracker page (`/p/$projectId/tracker`)

- FR-R1. The nav order is Next · Chats · Graph · Tracker · Improve. The Tracker has no badge.
- FR-R2. The summary line shows counts per kind (for example, "18 bugs · 145 questions · 6 features").
- FR-R3. A search field filters by title, slug, tags and body. It is case-insensitive and lives in the URL as `q`.
- FR-R4. State chips: All open · Ready · Taken · Waiting · Done N.
  - Each chip shows its count.
  - All open is the default.
  - Done N lists Done and Dropped tasks, and nothing else.
  - The selected chip is in the URL.
- FR-R5. Tag chips show `#tag · count` and toggle a tag filter. The row of chips scrolls horizontally on narrow screens.
- FR-R6. Rows are grouped by kind (Bugs, Questions, Features). Each group header shows its count. Within a group, rows are sorted by unblocks count (highest first), then by `createdAt` (newest first).
- FR-R7. A row shows:
  - the kind;
  - the title;
  - a meta line with the slug and tags, plus a Taken or Waiting chip when it applies;
  - "unblocks N" when N > 0;
  - a show-in-graph button when the task is taken.
- FR-R8. Clicking a row opens the **task sheet**. On a desktop it's a side sheet; at 390 px it's a bottom sheet. The sheet shows:
  - the title, kind, slug and tags;
  - the markdown body, rendered like chat markdown;
  - "Blocked by" and "Blocks" lists, each linking to that task's sheet;
  - the taking thread, linked, and past threads;
  - actions: Start (when not taken), Open thread (when taken), Edit, Close or Reopen, Delete (only when nothing references the task).
- FR-R9. Start opens the shared new-thread composer (`features/threads/new-thread/new-thread-composer.tsx`) with a removable `Task: <title>` chip. Send creates a root whose first message includes the task's title and body as context, and the root takes the task. When the task is Waiting, the composer says so, and a Build request from that root queues as waiting until its blockers are Done (FR-T2).
- FR-R10. + New task opens the shared composer with no model picker and no branch picker. Send creates the task right away with a placeholder title (the first line of the text) and kind `question`. A background model call then sets the title, kind and tags, unless the user has already edited them (the same rule as `threads/title/thread-namer.ts`).
- FR-R11. Updates are live through the existing sync topics. The Tracker never shows a "Refreshing…" state.
- FR-R12. Empty states: "No tasks yet" with + New task; "No tasks match" with Clear filters.

### Chats page (slim)

- FR-C1. Chats lists the project's graph threads only. Improve drivers are excluded.
- FR-C2. The top row is the search field plus + New chat. The root picker, sort menu and Graph filters are removed from Chats, and the old Tracker filters move back to the Tracker's thread view only where FR-R* needs them.
- FR-C3. Rows are ordered by newest activity. Each row shows the title, "N messages", a Branch chip for non-HEAD threads, the status chip, and "n/m branches" for a HEAD with a fork group.
- FR-C4. Archived threads stay reachable through an "Archived" toggle.

### Graph

- FR-G1. The + New root dialog has two tabs:
  - **New root**: the shared composer plus a Task type control (Auto · Bug · Question · Feature, default Auto). The root's first turn is told to call `search_tasks` and then either take a match or `file_task` with that kind (Auto lets the agent choose). The root takes the resulting task.
  - **From tracker**: a searchable list of Ready and Waiting tasks. Picking one behaves like FR-R9.
- FR-G2. A graph card whose thread has taken a task shows the kind chip and, when N > 0, "unblocks N" in the accent colour.

### Improve

- FR-I1. Improve stays a per-project list of feature drivers, working on whatever repo the project points to.
- FR-I2. Start (shared composer) creates the driver as today, files a `feature` task with the user's text as its body, and has the driver take it.
- FR-I3. Drivers get the agent tools of FR-A1 to FR-A5, and the driver prompt tells them to file bugs and questions they find.
- FR-I4. An Improve row shows the model-written title, "N messages", the driver's status chip, and the feature's progress (for example, "wave 2 · 3/5 done") once nodes have launched.

### Next

- FR-N1. No change. Tasks never appear in Next.

## 5. States, data and interfaces

- Storage follows `features/plans/plan-docs.ts`:
  - `canopy.tasks`: a session-scoped doc family, one member per task.
  - `canopy.taskIndex`: a singleton listing task ids per project, in creation order, plus `requestId` replay records.
- Shared contract (`packages/shared/src/features/tasks/`):
  - `Task` and `TaskState` Zod schemas;
  - `TaskKind = "bug" | "question" | "feature"`;
  - the tool parameter schemas for FR-A1 to FR-A4;
  - typed errors: `task-taken`, `blocker-cycle`, `no-taken-task`, `task-referenced`.
- Endpoints, all project-scoped and each with a `requestId` where it writes:
  - `GET /projects/:id/tasks`: rows with derived state and unblocks count;
  - `GET /tasks/:id`;
  - `POST /projects/:id/tasks`: create from free text (FR-R10);
  - `PATCH /tasks/:id`;
  - `POST /tasks/:id/close`, `POST /tasks/:id/reopen`, `DELETE /tasks/:id`;
  - `POST /tasks/:id/blockers`, `DELETE /tasks/:id/blockers/:blockerId`;
  - `POST /tasks/:id/undo-file`.
  - `POST /roots` accepts an optional `task`: `{ from: "existing", taskId }` takes that task when the root is created, and `{ from: "new", kind }` tells the first turn to search, then `take_task` a match or `file_task` with `take: true`. `POST /projects/:id/improve` accepts an optional `taskId`; without one the driver takes no task at Start.
  - There is no HTTP take route. A thread takes a task only through root creation, Improve start, or the `take_task` agent tool.
- Thread rows and graph nodes gain an optional `taskId`. The web reads the task's kind, slug and unblocks from the live tasks topic.
- Sync: a project task topic sends task changes to the Tracker, the task sheet and graph cards.

## 6. Architecture and implementation constraints

- Feature folders: `packages/server/src/features/tasks/`, `packages/web/src/features/tracker/` (the page and task sheet), and `packages/shared/src/features/tasks/`. No barrels.
- Task writes go through one serial path per project, so two filings cannot pass the duplicate check together.
- FR-T4 hooks into the existing lifecycle transitions; it adds no polling.
- The web reuses `SearchField`, `NewThreadComposer`, the markdown renderer and the status chips.

## 7. Failure handling and observability

- Every write endpoint replays by `requestId`, so a retried request causes no duplicate.
- A failed model call in FR-R10 keeps the placeholder title and kind; it is logged at debug level, like `thread-namer.ts`.
- Typed tool errors reach the agent as tool results, so it can recover (for example, take the existing task after `duplicateOf`).

## 8. Security, privacy and accessibility

- Tasks stay on the pi-canopy server, behind the same auth as threads.
- The Tracker has a visible or screen-reader-only `<h1>`. Chips are toggle buttons with `aria-pressed`. The task sheet traps focus and returns it to its row when it closes. Rows are links.
- At 390 px: no horizontal page scroll, the chip rows scroll on their own, and the task sheet is a bottom sheet with a safe-area inset.

## 9. Migration and rollout

- New docs only. Existing projects start with an empty Tracker. No thread is changed.
- The slices ship in this order. Each one can be used on its own:
  1. Task contract and store (shared schemas, server store, endpoints, state derivation, FR-T*).
  2. Agent tools and the Filed card (FR-A*).
  3. Tracker page and task sheet (FR-R*), including the mock API.
  4. Slim Chats (FR-C*).
  5. Graph + dialog and cards (FR-G*).
  6. Improve driver takes a feature task (FR-I*).

## 10. Test plan and acceptance criteria

- AC-T1. Unit tests cover state derivation: each state, the order of the checks, and a blocker that is Dropped (still blocks) or Done (doesn't).
- AC-T2. A blocker cycle is refused, both directly (A→B→A) and transitively.
- AC-T3. Taking a taken task returns `task-taken`. When the thread becomes Done the task is Done; when the thread is Dropped the task is Ready again.
- AC-A1. `file_task` with a near-duplicate title returns `duplicateOf` and creates nothing. With `distinct: true` and a reason, it creates the task.
- AC-A2. Two concurrent `file_task` calls with the same title create one task.
- AC-A3. Undo deletes an untouched task and drops a referenced one.
- AC-R1. A Tracker route test covers search, chips, tag chips and the grouping and order of FR-R6, against the mock API.
- AC-R2. Start from a task sheet creates a root with the task taken, and the row then shows Taken.
- AC-R3. Screenshots at 1280 and 390 px of the Tracker, the task sheet and the empty states.
- AC-C1. Chats shows no root picker or filters and excludes Improve drivers.
- AC-G1. Graph From tracker starts a root that takes the picked task. Cards show the kind and "unblocks N".
- AC-I1. Improve Start files no task: the driver row has no `taskId`. Start with a `taskId` takes that task, and the row shows the status chip.

## 11. Open questions

- Q1. The duplicate threshold for FR-A2 will be tuned against real filings once agents use it.
- Q2. Is "Waiting" the right user-facing word for a blocked task, given the thread status of the same name? The working answer is yes (Ship uses it); revisit if it confuses.
- Q3. Should FR-I4's wave progress live on the driver or on its feature task? Decide in slice 6.
