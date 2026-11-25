# pi-canopy — Specification

Status: draft v2 (interview and two grill rounds folded in). Where §12 conflicts with an earlier section, §12 wins.
Date: 2026-11-24
Owner: rielj

## 1. Context and problem

Long design and build efforts with an agent do not fit in one linear chat. A topic splits into sub-questions, some sub-questions depend on others, some turn into code, and the user loses track of what is open, what is blocked, and what needs them.

The reference app (screenshots in the interview) solves this with **branching threads**:

- A **HEAD** (root) is a top-level topic bound to a project.
- A thread can **fork** into several branches at one point. The parent shows a *fork group* card ("Fork · 0/2 settled · In progress") listing each branch with its status and a **Complete** button, plus **Add branch** and **Cancel fork**. The parent can still be replied to while its branches are open.
- Branches can depend on sibling branches ("Waiting on sibling"). A **graph** view lays out every root as a DAG with status-coloured nodes and solid or dashed edges. Each card shows its kind (HEAD/THREAD/DRAFT), its title, its mode and model ("discuss · gemini-4-neon"), a status chip (Waiting 2/5, Needs you, Discussing, Building, Queued #1, Done), and an "unblocks N" count.
- A **chat view** has an outline sidebar, a markdown transcript with a per-message usage footer, and a composer with mode (Discuss), a fork-count chip, **Build**, **Done**, **Send**, and a **⋯ Thread actions** menu: Fork conversation, Spin off a side quest, Lineage & graph, Complete branch, Drop branch, Run settings, Copy link, Summarize, Archive, Delete.
- A **chat list** shows every thread with message count and Branch/Building chips.

pi-canopy rebuilds this on **Pi Durable** (`@earendil-works/pi-durable`), which already provides durable conversations, forks at any entry, typed documents committed with entries, live watches for many clients, task ownership, compaction, and crash recovery.

## 2. Goals and non-goals

### Goals (v1)

1. Run many branching agent conversations concurrently from one local server, with every run surviving a server crash or restart.
2. Model branching explicitly: HEADs, fork groups, branches, sibling dependencies, and computed statuses.
3. Render all roots as an interactive, fast, good-looking DAG.
4. Let any thread switch to **build** mode, where a coding agent works in an isolated git worktree and commits to a thread branch.
5. When all branches of a fork group settle, feed their summaries back into the parent automatically.
6. Use the user's existing pi credentials (`~/.pi/agent/auth.json`) and default model.
7. Allow access from other devices on the LAN or tailnet, protected by a bearer token.

### Non-goals (v1)

- The Tasks tab. The data model must not preclude it; see §11. (Chats and Next are W11; Improve is W13.)
- Multiple user accounts, roles, or shared hosting.
- Pushing branches, opening PRs, or merging into the base branch. The app never runs `git push`.
- Mobile-optimised layout beyond "usable on a tablet".
- Image input in the composer (the icon is present in the reference app, but deferred).
- Replacing the pi coding agent CLI.

## 3. Users and workflows

Single user (the owner), possibly on several devices or browser tabs at once.

### W1 — Start a root

1. The user presses **+** on the Graph or Chats page.
2. The user enters a title, a repo path (must be a git repo on the server machine), a base branch (default: current branch), and an optional first message.
3. The server creates a HEAD conversation, records the repo binding and the base commit's short SHA (shown in the header as `about <sha4>`), and submits the first message if given.

### W2 — Discuss

1. The user sends messages in a thread. Discuss runs start at once (no queue) and stream into every open client.
2. The agent may call `propose_threads` to suggest branches. The proposal appears in the chat as a plan card (W12). No branch exists until the user presses **Launch**.

### W3 — Fork a conversation

1. From Thread actions → **Fork conversation**, or from a message's hover menu, the user picks an anchor message (default: latest).
2. The server creates a Pi Durable fork at that entry. The child shares history up to the anchor.
3. The branch is added to the parent's fork group at that anchor (created if absent).

### W4 — Spin off a side quest

1. From Thread actions → **Spin off a side quest**, the user gives a title and an optional instruction.
2. The parent agent writes a short brief: goal, relevant context, constraints. This runs as a side task and does not block the parent's queue.
3. The server creates a fresh child conversation seeded with the brief and adds it to the fork group as a branch.

### W5 — Work a branch

1. Opening a DRAFT or Ready branch shows its brief. Sending the first message (or pressing **Start**) activates it.
2. A branch whose dependencies are not Done shows "Waiting on sibling". The user can override this and start it anyway, which needs a confirmation.

### W6 — Complete or drop a branch

1. **Complete branch** / **Done**: the branch agent writes a result summary: decisions, open questions, and for build threads the branch name, commits, and changed files. The user can edit the summary before confirming. The branch becomes Done.
2. **Drop branch**: the branch becomes Dropped (with an optional reason). Its run is aborted, and a build worktree is removed while its git branch is kept.
3. **Cancel fork** (on the parent's group card) drops every branch that has not settled.
4. When every branch in a group has settled (Done or Dropped), the server submits one input to the parent containing all summaries. The parent runs a synthesis turn automatically.

### W7 — Build

1. **Build** in the composer sends the message in build mode and switches the thread to build mode.
2. The thread enters the build queue (FIFO, global cap, default 2) and shows "Queued #n". While it waits, the chat shows the queued message as a dimmed user bubble with "Queued #n · Starts when a worktree is free" and **Cancel**, instead of "No messages yet." The bubble becomes the normal first message when the run starts. Cancel removes the message from the queue.
3. When dequeued, the server prepares a worktree (§6.6) and the coding agent runs there with read/write/edit/bash.
4. The agent commits to `pi-canopy/<thread-slug>`. The chat view shows the branch, the commits, and a diff against the start point.

### W8 — Navigate the graph

- Pan, zoom, minimap, and fit view. Filter by root ("All roots (N)" dropdown).
- Filter threads: a text search over titles, plus status groups (Needs you, Running, Queued, Waiting, Ready, Done, Dropped, Archived) and mode (Discuss, Build). Threads that don't match are dimmed, and the layout doesn't change. "Hide settled" removes Done, Dropped and Archived threads, but keeps any ancestor that connects a visible thread. The filter lives in the URL, so a reload or a shared link keeps it.
- Click a node to open its chat. Hover a node to highlight its lineage and dependency edges.
- **Lineage & graph** from a chat opens the graph focused on that thread's ancestors and descendants.
- The list toggle shows the same data as an indented list.

### W9 — Housekeeping

- **Run settings**: model, thinking level, mode (discuss/build), extra instructions.
- **Summarize**: manual compaction (`conversation.compact()`) with optional instructions.
- **Copy link**: copies `/<rootId>/t/<threadId>` (no token in the link).
- **Archive**: hides the thread and its subtree from default views. Runs stop and nothing is deleted. Reversible.
- **Delete**: hard-deletes the thread subtree after a typed confirmation. Worktrees are removed, git branches are kept.

### W10 — Chat panels (reference screenshots, 2026-11-24)

Four chat-view surfaces. Each opens as an anchored popover on desktop and a bottom sheet on phones.

1. **Breadcrumbs.** Under the chat title, the path from the root's HEAD to the current thread: `Root › … › Parent › **Current**`. Every crumb except the current one links to that thread's chat. When the path does not fit, the middle crumbs collapse into a `…` button that lists them. On phones only the parent and the current thread show beside `…`. The header subline shows `model · Mode`.
2. **Lineage & dependencies** (⋯ → Lineage & graph, or the fork-count chip):
   - **Path**: the same crumbs, wrapped.
   - **Siblings · n/m done**: one chip per branch of this thread's fork group, with a status icon. A chip opens that branch.
   - **Pull prompt**: for each Done sibling or dependency whose summary this thread has not pulled: "\"X\" finished — pull its summary?" with Pull and Dismiss. **Pull** adds the summary to this thread as a context entry (`canopy.pulled_summary`) without starting a reply. The next reply sees it. It is idempotent per source thread. Synthesis still runs when the fork settles.
   - **Waits on**: this thread's `dependsOn` as removable chips, then **Link a thread this waits on…**, a search box over every live thread in the same root except this thread and its descendants. Cycles are refused (FR-11).
   - A **Graph** button opens the graph focused on this thread (W8).
3. **Run settings** (⋯ → Run settings, or the mode chip in the composer):
   - **Phase**: Discuss or Build. Discuss is read-only; Build edits files in the thread's worktree. Changing it records a mode change (FR-4).
   - **Build execution**: **Queued** waits for a build slot (W7.2). **Off-queue** starts at once and does not count against the cap. Every build runs in its own worktree either way.
   - **Auto-complete branch when build succeeds**: when a build run ends without a failure, the server starts the completion turn (W6.1) itself. Branches only.
   - **Advanced** (collapsed): model, thinking level, Needs-you mode, extra instructions.
   - The primary button is **Save**. With Build selected on an idle thread it is **Start build**, which saves and sends `Start.` in build mode.
4. **Fork conversation** (⋯ → Fork conversation; replaces the separate Fork and Side quest dialogs):
   - **Multi-branch** tab: an optional **Focus / split hint**, **Branch execution** (Queued, Off-queue; applies to branches that build), and collapsed **Options** (anchor message, default mode, the inherited-token hint from §12).
     - **Split with AI** asks the splitter model (`config.splitterModel`, default: the thread's model) to break the open questions at the anchor into independent branches, using the hint. Each proposal becomes a DRAFT in the open fork group, exactly like `propose_threads` (FR-15). It runs in the background, is replay-safe by `requestId`, and the fork card shows "Splitting…" until the drafts arrive. A failure shows on the card with Retry.
     - While a split runs, the thread's status is **Splitting** (FR-12, ranked with the running statuses; running tone on the graph card and its parent edge). A failed split shows on the fork card, not as a status.
     - **Manual draft** creates one fork branch at the anchor; its title comes from the first line of the hint, or "Branch n".
   - **Side quest** tab: title and optional instruction (W4).
5. **Fork card on the parent** (adds to FR-8):
   - Header chip: "In progress" while no branch is Done, "N complete" once some are.
   - A Done row shows Done and **Reopen**, plus a collapsed **Summary** with the branch's summary. Reopen makes the branch active again and reopens its group if it had settled (§12). On re-complete, the parent gets a new synthesis with only the changed summary.
   - A row with dependencies shows "Waits on: A, B" (titles).
   - Footer: Add branch, **Pull N completed now** (only when N > 0 Done branches whose summaries the parent has not pulled), Cancel fork. Pull adds those summaries to the parent as `canopy.pulled_summary` entries without a reply. The synthesis at settle lists already-pulled branches by title only.
   - Banner (FR-10): "Waiting on N open branches — you can still reply here anytime, or work through the branches first."
6. **Chat header and composer**: the subline is `model · Mode · execution`, and on a root it adds `about <base short SHA>`. A root has no breadcrumbs and no Done button. The composer placeholder is `Discuss (parallel, off-queue)…` or `Build (queued)…`, from the thread's mode and build execution.
7. **File links** (references: a tool row `read packages/server/src/features/auth/auth.ts`, and paths as accent-coloured inline code in an assistant reply):
   - In assistant replies, inline code that looks like a file path is a link, styled in the accent colour on the inline-code chip. "Looks like a path": contains `/` and its last segment has an extension, or is a bare file name with a known source extension (`auth.ts`, `README.md`). A `:12`, `:12-20` or `#L12` suffix selects lines. Code blocks and user messages are not linked.
   - In tool rows, the path argument of `read`, `edit` and `write` is a link the same way.
   - Clicking opens the **file viewer**: a right-side panel on desktop, a full-screen sheet on phones. It shows the repo-relative path, Copy path, syntax highlighting (the transcript's Shiki setup) with line numbers, and scrolls to and highlights the selected lines. Escape closes it and focus returns to the link.
   - `GET /threads/:id/files?path=` resolves the path against the directory the thread's tools use: the build worktree if the thread has one, else the root's repo. A build thread whose worktree was removed reads from its branch (`git show <branch>:<path>`, suffix matches over `git ls-tree -r <branch>`). If the branch is gone too, it reads the root's repo and the response carries `source: "root"`, so the viewer shows "Showing the current version; this thread's branch no longer exists." Exact repo-relative match first. Otherwise, a unique suffix match over the repo's tracked and untracked, not-ignored files (so `maps/02-words.sexp` resolves). Several matches return 409 `ambiguous` with the candidates, which the viewer lists. Nothing matches: 404, and the viewer says so.
   - Read-only. Refused: paths that leave the directory (`..`, absolute paths outside it, symlinks pointing outside), anything under `.git/`, and the config and secret paths of §8. Files over 512 KB return the first 512 KB with `truncated: true`. Binary files return `binary: true` and no content.
8. **Copy and download in the transcript**:
   - Every code block in a reply has a Copy button in its header, next to the language label. It's always visible, not only on hover, so it works on touch screens. After a click, it shows "Copied" with a check for 2 seconds, and a screen reader announces it. It copies the raw code, not the highlighted markup and not the line numbers.
   - `bash` tool rows have Copy for the command, and Copy for the output once the row is expanded.
   - Images (attachments in messages, images in tool results, and Markdown images in replies) have **Copy image** and **Download**. They're in the full-size viewer's header, and on desktop also on the thumbnail when it has hover or focus. Copy image writes `image/png` to the clipboard and converts other formats to PNG first. When the browser can't write images to the clipboard, the button is hidden. Download saves the original bytes as `image-<n>.<ext>`, with the extension taken from the MIME type.

### W11 — Chats and Next (reference screenshot, 2026-11-25)

Two pages over the same thread data. Both are views: they add no new thread state except tags (FR-11a).

1. **Chats** (`/chats`): every thread, across all roots, as a flat list. It replaces the separate Tracker page (2026-11-25); an old `/tracker` link redirects here and keeps its search. One row per thread:
   - Short id in monospace (`84a3`): the shortest prefix of the thread id, at least 4 characters, that is unique among all threads. The server computes it and sends it as `shortId`.
   - Title, one line, truncated with an ellipsis, followed by a `Branch` chip for non-roots (FR-33). The full title is in the row's accessible name.
   - A meta line, dot-separated: the root title (only when showing all roots), then the tags, the message count, the last activity (`5m`), then `waits on <shortId>, <shortId>` for dependencies that are not Done. Each short id in `waits on` is a link that scrolls to and highlights that row.
   - The status chip (FR-12 label and tone), right-aligned.
   - A **Show in graph** icon button (44 px hit area, `aria-label` "Show <title> in graph") that opens the graph focused on the thread, like **Lineage & graph**.
   - Clicking the row opens the chat.
   - A search bar above the list matches every word of the title, in any case (`?q=`). Escape clears it.
   - Filtering reuses the W8 filter (status groups, mode, Hide settled), the root dropdown, and a tag filter. All of it lives in the URL in the same format as the graph, so switching between Graph and Chats keeps the filter. Archived threads show only when the Archived status group is selected; the ⋯ menu's **Archived chats** opens that view.
   - Sort: by last activity, newest first. A sort menu also offers Date created and Status (FR-12 rank, then last activity).
   - Below `md`, the status chip moves under the meta line and the graph button stays on the right.
   - Empty state: "No chats yet" with a **New chat** button. With a filter that matches nothing: "No threads match" with **Clear filter**.
2. **Next** (`/next`): what needs the user, ranked. Rows use the Chats row layout. A row is shown when the thread is `Needs you`, `Failed`, or `Behind dep`, when it has a pending plan (W12), or when it is `Ready` and not auto-start. Groups, in this order, each oldest first by last activity:
   1. Needs you. The meta line shows the first line of the last assistant message, or the recorded merge conflict.
   2. Failed. The meta line shows the failure reason.
   3. Behind dep. The meta line names the dependency that moved.
   4. Plan to review. The meta line shows "Plan: N branches". The row opens the chat scrolled to the plan card.
   5. Ready. The row has a **Start** button.
   - Empty state: "Nothing needs you." with a link to Chats.
3. **Nav:** the main nav gets **Next**, with a badge counting its rows in the existing badge style. Chats is already in the nav. Improve is added by W13. Tasks stays out (§2).
4. **Tags** (FR-11a) show on Chats and Next rows, in the chat header, and in the graph filter. In the chat header, tags are editable: an input with autocomplete from existing tags. Agent suggestions show as dashed chips with a `+`. Clicking one accepts it, and its `×` dismisses it.

### W12 — Plans (reference screenshot, 2026-11-25)

1. `propose_threads` (FR-15) creates a **pending plan**, not threads. The tool result tells the agent: "Plan shown to the user. Branches are created only if they press Launch." The agent then ends its turn.
2. The plan renders in the chat at the tool call as a card. For each branch, the card shows its title as a heading, the brief as Markdown (with file links, W10.7), and the mode, dependencies and tags. Under the last branch is the action row:
   - **Launch N branches** (primary). It creates the N branches in the thread's open fork group in one request, with the plan's titles, briefs, modes, dependencies and tags, and sets `autoStart` on each. Branches whose dependencies are all Done start at once: their brief is sent as the first message, and build branches enter the build queue. The rest show `Waiting on sibling` and start by themselves when they become Ready (FR-12a). The label uses the right plural ("Launch 1 branch").
   - **Edit plan**. It turns the card into an editor. For each branch you can edit the title, brief, mode, dependencies and tags, and you can remove the branch. You can also add a branch. Dependencies can point at other branches in the plan or at existing live threads in the root (FR-11). **Save** keeps the plan pending; **Cancel** reverts. Launch is disabled while the editor has unsaved changes.
   - **Discard** (text button). The card collapses to "Plan discarded (N branches)" with **Restore**. Nothing else changes.
   - After Launch, the card collapses to "Launched N branches" and lists each branch with its live status chip. Each one links to its chat.
   - A plan can be launched once. A second Launch with the same `requestId` returns the first result (idempotent). A Launch from another tab after the first one returns 409, and the card shows the launched state.
3. A thread can have several pending plans. Each one is independent. Pending plans count toward Next (W11.2).
4. Split with AI (W10.4) keeps creating drafts directly, because the user already asked for the split in the dialog.
5. **Thread links in replies.** A Markdown link whose target is a thread route (`/r/<rootId>/t/<threadId>`) or `thread:<shortId>` renders as an orange underlined in-app link with the thread title as its tooltip, and opens that chat. `canopy_context` (FR-19) lists the short ids of the threads it names, so the agent can link them. A link to a deleted or unknown thread renders as plain text with a "not found" tooltip.

### W13 — Improve (reference screenshots, 2026-11-25)

Improve is where the user asks pi-canopy to change itself. Each request becomes an ordinary thread that works on pi-canopy's own repository.

> **Superseded (improve-drivers-standalone):** items 1 and 3 below no longer hold. A Start creates a standalone driver: it joins no fork group, files no task, and its threads never show in Graph (the Improve root is hidden there). See `loop-factory-spec.md` FR-I2 and `tracker-tasks-spec.md` W6.

1. **The Improve root.** The server keeps one root marked `system: "improve"`, titled "Improve". Its repo path is `improve.repoPath` from `config.json`. When that key is unset, the server uses the git top level of its own source directory, if that directory is in a git checkout. The root is created on the first Start, with the checkout's current branch as its base. ~~It is a normal root: its threads show in Graph, Chats and Next, and the graph root filter can hide it.~~ Superseded: the Improve root never shows in Graph.
2. **Not configured.** If there is no repo path (for example, pi-canopy was installed from npm), the Improve page shows "Point Improve at a pi-canopy checkout" with a path input. The path is validated like `POST /roots` (FR-1) and saved to `improve.repoPath`.
3. **The Improve page** (`/improve`):
   - At the top, a multi-line composer that accepts images like the chat composer (FR-34), a mode toggle (Build by default, or Discuss), and a **Start** button. Cmd/Ctrl+Enter starts.
   - ~~Start creates a side quest of the Improve HEAD.~~ (Superseded: the side quest is standalone, with no fork group.) Its title is the first line of the text, cut to 80 characters. Its brief and first message are the full text with the images. A Build request enters the build queue, so it shows `Queued` until a worktree is free. The page then opens the new thread.
   - Below the composer, the Improve threads, newest activity first. Each row shows the title (1-line clamp), `N messages`, and the status chip. Done and Dropped threads are listed after the rest, dimmed.
   - Empty state: "Nothing to improve yet. Describe a change above."
4. **An Improve chat** (`/improve/t/:threadId`) is the normal chat view (W10) inside the Improve tab. The header has a back arrow to `/improve`, the title, and the meta line `<model> · <Build|Discuss> · <status>`. The same thread also opens at its root route (`/r/:rootId/t/:threadId`).
5. **Nav:** **Improve** comes after Next. Its badge counts Improve threads that are Running, Queued, or Needs you.
6. **Applying a change.** Improve uses the normal build and completion flow (§12). pi-canopy never restarts itself. After a Build thread's branch is merged into the base branch, the thread shows "Restart pi-canopy to use this change."
7. **Agent context.** `canopy_context` (FR-19) tells an Improve thread that its repo is pi-canopy itself, and gives the repo's `AGENTS.md` path so the agent follows the project's own rules.

## 4. Functional requirements

Each requirement is testable. IDs are referenced in §10.

### Threads and roots

- **FR-1** A root (HEAD) has: title, repo path (absolute, must contain `.git`), base branch, base short SHA, created time.
- **FR-2** Every non-root thread has exactly one parent thread and belongs to exactly one fork group of that parent.
- **FR-3** Thread kinds: `head`, `fork` (shares parent history up to the anchor), `side_quest` (fresh conversation seeded with a brief). The graph card label is HEAD for heads, DRAFT for threads with no user or assistant messages yet, and THREAD otherwise.
- **FR-4** A thread has a mode, `discuss` or `build`, shown on its card and in its header. Mode changes are recorded in the transcript.
- **FR-5** A thread has a lifecycle: `draft` → `active` → `completed` | `dropped`. `archived` is a flag that can be set from any state and cleared again.

### Fork groups

- **FR-6** A fork group belongs to one parent thread and is anchored at one parent entry. It has an ordered list of branches and a state: `open`, `settled`, `cancelled`.
- **FR-7** A parent has at most one `open` fork group at a time. New branches (fork, side quest, `propose_threads`, Add branch) join the open group. If none is open, a new group is created anchored at the latest entry. A fork at an older entry also joins the open group but records its own anchor.
- **FR-8** The group card in the parent transcript shows "Fork · settled/total settled", a state chip, and a row per branch (title, status chip, Complete button), plus Add branch, Cancel fork, and Graph.
- **FR-9** A group becomes `settled` when all its branches are completed or dropped and it has at least one branch. Settling triggers exactly one synthesis input to the parent (idempotent via `requestId = synth:<groupId>`).
- **FR-10** While a group is open, the parent composer shows "Waiting on N open branches — you can still reply here anytime". Replying is allowed.

### Dependencies and status

- **FR-11** A thread has `dependsOn: threadId[]`: any live thread in the same root except itself and its descendants (W10.2). Cycles are rejected at write time. Build merges (§12.4) work for any dependency because a root has one repo. Add branch still offers siblings only.
- **FR-11a** A thread has `tags: string[]` (user-set) and `suggestedTags: string[]` (from the agent). A tag is lowercase, matches `^[a-z0-9][a-z0-9-]{0,23}$`, and a thread has at most 8. The server normalises input (trims, lowercases, maps spaces to `-`) and rejects anything still invalid. Forks and side quests inherit the parent's `tags`. The agent tool `suggest_tags({ tags })` adds to its own thread's `suggestedTags`, skipping tags already in `tags`. Accepting a suggestion moves it to `tags`; dismissing it removes it and the agent cannot suggest it again for that thread.
- **FR-12** Status is computed by one pure function, `deriveStatus(thread, graph, runtime)`, and is never stored. Precedence, first match wins:

| Status | Condition |
|---|---|
| `Archived` | archived flag set (hidden by default) |
| `Dropped` | lifecycle `dropped` |
| `Done` | lifecycle `completed` |
| `Building` | build mode and a run is active |
| `Discussing` | discuss mode and a run is active |
| `Splitting` | a Split with AI task for this thread is running (W10.4) |
| `Queued #n` | in the build queue at position n |
| `Failed` | last run ended with `runFailure` (shows the reason) |
| `Waiting n/m` | has an open fork group; n = settled branches, m = total |
| `Needs you` | active and idle, and either the newest entry is an assistant answer or a dependency merge conflict is recorded (FR-24, AC-7) |
| `Behind dep` | a dependency's recorded head is not in this thread's build start point (§12.4) |
| `Waiting on sibling` | has at least one dependency that is not Done |
| `Ready` | draft with all dependencies Done |

`Needs you` and `Behind dep` rank above `Waiting on sibling` because a build thread whose dependencies are still open can hit a merge conflict or fall behind, and the user has to see that.

Dependencies that are dropped, deleted, or missing from the projection are ignored for `Waiting on sibling` and `Ready`: they never block. Ready is only a status: the user starts the branch, unless it has `autoStart`.

- **FR-12a** A thread with `autoStart` (set by plan Launch, W12) starts by itself when its status becomes `Ready`: the server sends its brief as the first message, exactly once (idempotency key `autostart:<threadId>`), and clears `autoStart`. A build thread enters the build queue. Because dropped and deleted dependencies never block, dropping a dependency can start the dependent. Archiving a thread or editing its first message clears `autoStart`. The check runs when the projection changes and once at boot, so a restart does not miss a start.

- **FR-13** `unblocks N` is the number of distinct threads whose dependencies transitively include this thread and are not Done. It appears on a card only when N > 0 and the thread is not Done. Dropped or deleted threads are not counted and unblock nothing (their `unblocks` is 0), matching FR-12.
- **FR-14** Each thread's card shows: kind label, status chip, title (2-line clamp), and footer `<mode> · <model short name>` (or `Thread`/`TaskCard` for drafts per the reference), plus `unblocks N`.

### Agent tools (pi-canopy extension)

- **FR-15** `propose_threads({ threads: [{ key, title, brief, mode, dependsOn?: (key | threadId)[], tags? }] })` creates a pending plan (W12) in `canopy.plans` and returns its id. It creates no threads. It is replay-safe: a rerun after a crash finds its earlier plan by `api.taskId` and creates no duplicate.
- **FR-16** `write_summary({ summary })` is used only in the completion turn. It stores the branch result summary.
- **FR-17** Discuss mode tools are read-only: `read` and listing/search over the root's repo. No `write`, `edit`, or `bash`.
- **FR-18** Build mode tools are Pi Durable `CodingTools` (read, write, edit, bash) with cwd set to the thread's worktree.
- **FR-19** A system prompt section `canopy_context` (pi-durable section keys allow no dots: `/^[a-z][a-z0-9_-]*$/`, `harness/registry.js:5`) gives the agent its position: root title, lineage titles, fork group siblings with their statuses and summaries, its own brief, mode, and (for build) worktree path and branch.

### Runs and concurrency

- **FR-20** Discuss runs are not queued. Any number may run at once.
- **FR-21** Build runs go through a global FIFO queue with a configurable cap (default 2). The queue survives restart. Queue position appears as `Queued #n`.
- **FR-22** Abort (Esc in the composer, or Drop) aborts the conversation's current run via `conversation.abort()`.
- **FR-22a** While a run is active, the composer placeholder is "Steer, queue, or interrupt…" and its buttons are **Stop**, then a segmented **Interrupt / Queue / Steer** with Steer as the default (Enter). Steer sends with Pi Durable `whenBusy: "steer"`: the message joins the current run at its next tool-round boundary. Queue sends with `whenBusy: "followUp"`: it starts a new turn after the run ends. Interrupt aborts the run (FR-22) and then sends the message as a new run, under one `requestId`. Waiting messages render as queued rows until they are delivered. Stop only aborts.

### Git and worktrees

- **FR-23** A build thread's worktree lives at `<dataDir>/worktrees/<rootId>/<thread-slug>-<id6>` on branch `pi-canopy/<thread-slug>-<id6>`.
- **FR-24** Start point:
  - No build dependencies: the root's base branch tip at worktree creation.
  - One build dependency: that dependency's branch tip.
  - Several: a new branch from base, then `git merge --no-ff` of each dependency branch in `dependsOn` order. On conflict, abort the merge, leave the worktree clean on base, set the thread to `Needs you`, and post a system entry listing the conflicting files and branches.
- **FR-25** The agent commits its work. On run end, the server records the branch head SHA and the commit list since the start point.
- **FR-26** The app never runs `git push`, never moves the base branch, and never deletes a `pi-canopy/*` branch. Drop and Delete remove the worktree (`git worktree remove --force`) and keep the branch.

### Clients and sync

- **FR-27** Every open client sees transcript streaming, status changes, and graph changes within 250 ms of the commit on localhost.
- **FR-28** Two tabs editing the same thread (send, settings) never lose a write. Concurrent sends queue in pi-durable's order.
- **FR-29** A client that reconnects resumes from its last-seen state without reloading the page.

### Chat view

- **FR-30** The transcript renders markdown with GFM, code highlighting (Shiki), and tool call blocks (collapsed by default, expandable, with streamed output).
- **FR-30a** Activity grouping. Four or more tool calls in a row, with no assistant text between them, collapse into one row that counts them by kind ("2 globs, 1 grep, 1 command") followed by the first two targets and `+N` for the rest. Expanding it shows the individual tool blocks. Three or fewer stay as individual blocks. A thinking block renders as a collapsed row with its title (the first bold line or heading of the thinking text, else "Thinking") and its duration. While a run is active, a running count ("9 tool calls") shows under the activity.
- **FR-31** The outline sidebar lists the thread's user messages and, for each turn, the reply that ends it with that reply's markdown headings, scroll-synced, with "↓ Latest". Progress notes and tool-call steps inside a turn are left out; a step that asks the user (`ask_user`) or proposes threads keeps a line. The `canopy.context` section tells the model to start the final reply with an answer line and give each topic its own `##` heading.
- **FR-32** Each assistant message footer shows model, input tokens, cache write, cache read, output tokens (from pi-durable usage).
- **FR-33** The chat list shows title, message count, and chips (`Branch` for non-roots, plus status). It is sorted by last activity.
- **FR-34** The chat works like a standard LLM chat page for images. The composer accepts images by paste, drag and drop onto the chat, and a file picker. It shows thumbnails with remove buttons before sending. Images are sent as pi-ai `ImageContent` (base64 plus `mimeType`; PNG, JPEG, GIF, WebP; limits exported by `@pi-canopy/shared`). The transcript renders user images and image tool results inline. Clicking one opens a full-size view.

## 5. States, data, and interfaces

### 5.1 Storage

- One Pi Durable session in SQLite at `<dataDir>/harness.sqlite`, via `openNodeSqliteStorage`.
- `<dataDir>` defaults to `~/.local/share/pi-canopy`. Config lives at `~/.config/pi-canopy/config.json`, the better-auth secret at `~/.config/pi-canopy/auth-secret` (0600). Auth tables live in `<dataDir>/auth.sqlite`.
- Every pi-canopy thread is a Pi Durable conversation, created `ownerless`. Thread metadata lives in Pi Durable documents so it commits atomically with transcript entries and forks correctly.

### 5.2 Documents (defined with `defineDoc`)

`canopy.threads` (session-scoped doc family keyed by thread id; the row is written in the same commit as the create or fork, via `init`; boot reads all rows with one `scanDocuments`). Delete sets a tombstone (`deletedAt`), because pi-durable cannot delete conversations:

```ts
type ThreadDoc = {
  kind: "head" | "fork" | "side_quest";
  title: string;
  rootId: string;             // conversation id of the HEAD
  parentId: string | null;
  forkGroupId: string | null; // group in the parent
  anchorEntryId: string | null;
  brief: string | null;       // side quests and proposals
  mode: "discuss" | "build";
  lifecycle: "draft" | "active" | "completed" | "dropped";
  archived: boolean;
  dependsOn: string[];
  summary: string | null;
  dropReason: string | null;
  createdAt: number;
  repo?: { path: string; baseBranch: string; baseSha: string }; // heads only
  system?: "improve";          // W13: the one Improve root (heads only)
  build?: { branch: string; worktree: string; startSha: string; headSha?: string; commits?: string[] };
  deletedAt?: number;
  tags: string[];              // FR-11a; rows written before W11 read as []
  suggestedTags: string[];
  dismissedTags: string[];     // never suggested again
  autoStart: boolean;          // FR-12a
  planId?: string;             // set when created by plan Launch
};
```

`canopy.plans` (session-scoped doc family keyed by plan id):

```ts
type PlanDoc = {
  threadId: string;            // the thread whose agent proposed it
  entryId: string;             // the tool-call entry the card renders at
  taskId: string;              // replay key for propose_threads
  state: "pending" | "launched" | "discarded";
  branches: { key: string; title: string; brief: string; mode: "discuss" | "build"; dependsOn: string[]; tags: string[] }[];
  launched?: { requestId: string; threadIds: Record<string, string> }; // key → thread id
  createdAt: number;
  updatedAt: number;
};
```

`canopy.forks` (one per conversation that has branches, `fork: "initial"`):

```ts
type ForkGroup = {
  id: string;
  anchorEntryId: string;
  branchIds: string[];
  state: "open" | "settled" | "cancelled";
  createdAt: number;
  settledAt?: number;
};
type ForksDoc = { groups: ForkGroup[] };
```

The build queue is a session-scoped document `canopy.buildQueue` (`{ items: { threadId, enqueuedAt, requestId }[] }`). Settings that resolve global → root → thread live in `~/.config/pi-canopy/config.json` (global) and in `ThreadDoc` (root and thread overrides).

### 5.3 Server projection

The server keeps an in-memory **graph projection** (`Map<threadId, ThreadDoc>` + fork groups + runtime run state). It is built at startup by scanning conversations (`tx.scanConversations`) and kept current with `observeDoc` per thread row plus one session-wide `observeCommits` observer for entries and new conversations. One observer per conversation was rejected: each would hold that thread's live documents in memory (M1.3). `deriveStatus` and `unblocks` are computed from this projection. Clients never compute status themselves.

### 5.4 HTTP API (Hono, all under `/api`, bearer token required)

| Method | Path | Purpose |
|---|---|---|
| GET | `/roots` | List roots with summary counts |
| POST | `/roots` | Create root `{ title, repoPath, baseBranch?, message? }` |
| GET | `/threads?rootId=&archived=` | Flat thread list (chat list) |
| GET | `/graph?rootId=` | Graph projection: nodes + edges + derived status |
| POST | `/threads/:id/messages` | Send `{ text, mode?, requestId, whenBusy?: "steer" \| "followUp" \| "interrupt" }` (FR-22a; default `steer`) |
| POST | `/threads/:id/fork` | `{ anchorEntryId?, title }` |
| POST | `/threads/:id/side-quest` | `{ title, instruction? }` |
| POST | `/threads/:id/branches` | Add branch (draft) `{ title, brief, mode, dependsOn? }` |
| POST | `/threads/:id/complete` | Start the completion turn; `{ summary }` confirms an edited summary |
| POST | `/threads/:id/drop` | `{ reason? }` |
| POST | `/forks/:groupId/cancel` | Cancel fork group |
| PATCH | `/threads/:id` | Title, dependsOn, archived, run settings, tags, accept or dismiss a suggested tag, autoStart |
| GET | `/plans?threadId=&state=` | Plans for a thread, or pending plans for Next |
| PATCH | `/plans/:id` | Edit a pending plan's branches |
| POST | `/plans/:id/launch` | Create and start the branches (W12) |
| POST | `/plans/:id/discard` | Discard; `/restore` undoes it |
| POST | `/threads/:id/compact` | `{ instructions? }` |
| POST | `/threads/:id/abort` | Abort the current run |
| GET | `/improve` | `{ repoPath: string \| null, rootId: string \| null }` (W13) |
| PUT | `/improve/config` | `{ repoPath }`; validated like `POST /roots` (W13.2) |
| POST | `/improve` | Start `{ text, images?, mode?, requestId }`: creates the Improve root if needed, then the thread and its first message; returns `{ threadId }` (W13.3) |
| DELETE | `/threads/:id` | Delete the subtree (requires `{ confirm: title }`) |
| GET | `/threads/:id/diff` | Build diff against the start point |
| GET | `/models` | Models available from auth.json credentials |

Every mutating request carries a client-generated `requestId`. The server passes it to pi-durable `submit` or uses it as an idempotency key, so a retried request has no extra effect.

### 5.5 WebSocket (`/ws`, token sent in the first message, not the URL)

Client → server: `subscribe { topic: "graph", rootId? }`, `subscribe { topic: "thread", id, from? }`, `unsubscribe`.

Server → client:
- `graph.patch` — node and edge upserts/removals with derived status.
- `thread.value` / `thread.ops` — the Pi Durable `watch()` value and its Chord ops, relayed unchanged. The client applies them with Durable's `transcript.merge` / `transcript.resume` helpers.
- `error`.

### 5.6 Frontend routes

`/` → Graph (all roots) · `/chats` · `/next` · `/improve` · `/improve/t/:threadId` · `/r/:rootId` (graph filtered) · `/r/:rootId/t/:threadId` (chat) · `/pair#ott=<one-time-token>`.

## 6. Architecture and implementation constraints

### 6.1 Repository layout

```text
pi-canopy/
  package.json            # root scripts; pnpm-workspace.yaml lists packages/*
  packages/
    server/               # Node 24, Hono, ws, pi-durable, pi-ai
      src/
        app/              # boot, config, Harness.open, Hono app, WS hub wiring
        features/
          threads/        # roots, fork groups, dependencies, routes, docs
          runs/           # submit, cancel, run state, concurrency
          build/          # build queue, worktrees, merges, cleanup
          context-economy/  # filters, masking, compaction, recall, sections, vendor/
          models/         # credentials, model metadata overrides
          sync/           # projection, graph.patch, WS messages
        lib/              # cross-feature helpers with no feature knowledge
    web/                  # Vite, React 19, Tailwind, shadcn/ui, @xyflow/react, elkjs
      src/
        app/              # router, providers, app shell
        features/
          graph/          # React Flow canvas, ThreadNode, ThreadEdge, ELK worker
          chat/           # transcript, composer, run controls
          thread-actions/ # fork, side quest, complete, drop, build
          settings/
        components/ui/    # shadcn primitives (generated, not feature code)
        lib/
    shared/               # zod schemas + TS types for API/WS, deriveStatus (pure)
      src/
        features/<name>/  # schemas and pure logic, mirroring server feature names
  .plans/
```

**Feature folders.** Code is grouped by feature, not by type. Each `features/<name>/` holds everything that feature needs: routes, documents, tools, hooks, components, store, and tests (colocated `*.test.ts(x)`).

- **No barrel files** (decided 2026-11-24). There is no `index.ts` that re-exports a feature, and `packages/shared` has no root `export *`. Every import names the file that defines the symbol: `@/features/chat/composer/composer`, not `@/features/chat`. Features may import each other's files directly; there is no enforced public API.
- **Sub-feature folders.** When a feature grows, split it by what the code does, not by file type: `chat/composer/`, `chat/transcript/`, `threads/forks/`, `threads/lifecycle/`. Never `components/`, `hooks/`, `lib/` or `tests/` inside a feature. Tests stay next to the file they test. `just check` warns (does not fail) when a folder holds more than 15 non-test files.
- `app/` composes features. `lib/` and `components/ui/` hold code with no feature knowledge and never import from `features/`.
- Each package uses the `@/*` → `./src/*` path alias. Inside one feature, files may import each other relatively, including `../` between its sub-folders.
- `packages/shared` is imported through subpaths of its `exports` map, which maps `./*` to `./src/features/*.ts`: `@pi-canopy/shared/threads/thread` is `src/features/threads/thread.ts`. Inside `shared`, imports stay relative.
- oxlint enforces: `import/no-cycle` (no circular imports), `lib/` and `components/ui/` never import `features/`, no `../` that leaves a feature, no relative imports into another package.

### 6.2 Tooling

- Node 24 LTS via fnm. pnpm workspaces (`pnpm-workspace.yaml`, `pnpm-lock.yaml`).
- Lint: **oxlint**. Format: **oxfmt**. No Biome or ESLint/Prettier.
- Tests: **Vitest** (server, shared, web units). Playwright for E2E is a stretch goal for v1.
- Timing budgets (AC-9, the 500-node layout budget, AC-10) run in `just bench`, a separate Vitest run with nothing else on the machine's test slots. `pnpm test` excludes them, because they fail under full-suite load. `just bench` runs once before each merge, next to `just check`.
- TypeScript strict. Zod schemas in `shared/` are the single source for request/response types.

### 6.3 Pinned versions (as of 2026-11-24)

| Package | Version |
|---|---|
| `@earendil-works/pi-durable` | 1.6.0 (experimental; pin exactly) |
| `@earendil-works/pi-ai` | 1.6.0 (pin exactly, matching pi-durable) |
| `@earendil-works/chord` | as required by pi-durable 1.6.0 |
| `@xyflow/react` | ^13.0.2 |
| `elkjs` | ^0.12.1 |
| `oxlint` / `oxfmt` | ^1.94 / ^0.79 |

### 6.4 Harness setup

- `Harness.open(await openNodeSqliteStorage(path), { models, registry, env }, ctx)`, then `harness.resume()` at boot.
- `registry`: pi-canopy extension (sections, `propose_threads`, `write_summary`), a read-only tool set for discuss, `CodingTools` for build.
- `env({ cwd })` → `NodeExecutionEnv` whose cwd is the root repo (discuss) or the worktree (build).
- Mode switching uses `conversation.configure({ tools, ... })`, which pi-durable records in the transcript.
- `HarnessOptions.identity.attribution = { name: "pi-canopy" }`.

### 6.5 Models and credentials

- Read `~/.pi/agent/auth.json` for provider credentials (`anthropic`, `openai-codex`, `zai` present today) and `~/.pi/agent/settings.json` for `defaultProvider` / `defaultModel`.
- OAuth credentials are refreshed through `@earendil-works/pi-ai/oauth`. Refreshed tokens are written back to `auth.json` atomically (write temp + rename) under a lock file, so the pi CLI and pi-canopy do not clobber each other. See risk R2.
- Per-thread model and thinking level are stored in the conversation's agent via `configure`.

### 6.6 Build queue and worktrees

- The queue holds `{ threadId, enqueuedAt, requestId }`, persists durably, and starts the next entry whenever the number of active build runs is below the cap.
- Worktree creation, dependency merges, and cleanup run as server-side steps before the build submission. They are idempotent (they check for an existing worktree or branch first), so a crash between steps is safe on restart.
- The build agent's instructions require it to commit with descriptive messages and never push. The bash tool rejects `git push` (command guard in the tool wrapper).

### 6.7 Graph rendering

- `@xyflow/react` 13 with custom node component `ThreadNode` (HTML card, Tailwind) and custom edge `ThreadEdge`.
- Layout: **ELK layered** (`elk.algorithm: layered`, `elk.direction: DOWN`, `elk.layered.crossingMinimization.strategy: LAYER_SWEEP`, `elk.edgeRouting: SPLINES`, node spacing tuned to the card size). Each root is a separate component laid out side by side.
- ELK runs in a **Web Worker** (`elkjs/lib/elk-worker`). Layout is recomputed only when the topology changes (nodes or edges added or removed), not on status changes. Node sizes are fixed (card 260×96) so layout needs no measuring pass.
- Node positions animate between layouts (CSS transform transition, 200 ms ease-out; disabled under `prefers-reduced-motion`).
- Edges:
  - parent → child: solid
  - dependency: dashed
  - colour by the target's status: running = blue, needs-you = orange, done = green, other = neutral grey
  - running edges get a moving dash animation (disabled under reduced motion)
- Interaction:
  - hover highlights lineage and dims the rest
  - click opens the chat
  - right-click opens Thread actions
  - keyboard arrows move between nodes, Enter opens one
  - fit-view on root change
  - minimap
  - `onlyRenderVisibleElements`
- State: Zustand store fed by `graph.patch`. Node components subscribe to their own node by id only, per the React Flow performance guidance.
- Performance budget: 500 nodes, 60 fps pan/zoom on an M-series laptop, layout < 300 ms off the main thread.

### 6.8 Frontend stack

- React 19 with the React Compiler, Vite, TanStack Router (or React Router; decided in implementation), Tailwind v4, shadcn/ui.
- Dark theme matching the reference: near-black background, orange accent (#ff6a1a family), status colours as above.
- react-markdown + remark-gfm + Shiki for transcripts. The transcript list is virtualized for long threads.

### 6.9 Context economy

Goal: a pi-canopy thread costs about what the same conversation costs in the user's pi CLI setup. Implementation guide: `.agents/skills/context-economy-port/SKILL.md`. Code lives in `packages/server/src/features/context-economy/`.

- **Window cap:** wrap `Models` so `getModel()` returns the `contextWindow` and `maxTokens` overrides from `~/.pi/agent/models.json` (200k today). Compaction settings come from `~/.pi/agent/settings.json`: `reserveTokens` 20k (compaction at 180k), and `keepRecentTokens` 30k for `anthropic/claude-opus-5-5` only (a per-model override). Other models fall back to Durable's default (20k), because `settings.json` has no global `keepRecentTokens`. Precedence: per-model override, then the global setting, then `DEFAULT_COMPACTION_POLICY`. `~/.config/pi-canopy/config.json` can override each value: top-level `modelOverrides` keyed `"provider/modelId"` with `{ contextWindow?, maxTokens? }`, and `compaction` in the `settings.json` shape plus `backgroundTokens`. Overrides replace catalog values; they are not a min().
- **Write-time shaping:** condensed-milk's bash filters run in `ToolHooks.afterTool`. Raw output goes to a zstd blob store at `<dataDir>/blobs/<sha256>`. The `env` filter's raw output is never stored.
- **Masking (M3, spike-gated):** when usage crosses 30%, 45%, and 60% of the cap, a task commits `ContextEdit` `replace` entries that swap old tool results for placeholders. The cutoff lives in the transcript, so restarts, forks, and every client compute the same request.
- **Compaction (M3):** automatic compaction is the ported pi-vcc summary in `CompactionHooks.beforeCompact` (no model call). Manual Summarize uses Durable's LLM summarizer.
- **Recall:** one `recall` tool covers `vcc_recall` and `cm_recall`, reading stored entries plus blobs.
- **Prompt sections:** the caveman block and the condensed-milk explainer are constant system-prompt sections.
- **Vendored code:** the pure cores of condensed-milk 1.14.0 (`filters/*`) and pi-vcc 0.11.2 (`core/*`, `extract/*`), both MIT, are copied into `context-economy/vendor/` with attribution.
- **Spend:** `maxTurns` 30 for discuss and 80 for build. A 20M daily token cap pauses only unattended runs. No dollar cap.

## 7. Failure handling and observability

- **Server crash or restart:** Pi Durable resumes interrupted runs. The build queue and worktree steps are idempotent. Clients reconnect with backoff and resume their watches.
- **Model errors:** `runFailure` in `docs["pi.live"]` surfaces as a `Failed` status with a reason and a **Retry** button (resubmits with a new requestId).
- **Tool interrupted by crash:** follows Pi Durable semantics. Replay-safe tools rerun; others are reported to the model as interrupted.
- **Merge conflict on build start:** `Needs you` + system entry (FR-24).
- **Repo path missing or not git:** root creation fails with 400. If the repo disappears later, build start fails with a `Failed` status and a clear reason.
- **auth.json missing a provider:** that provider's models are hidden from `/models`. A thread pinned to it fails with a reason naming the provider.
- **Logging:** structured JSON logs (pino) to stdout and `<dataDir>/logs/`. Pi Durable OpenTelemetry spans are off by default; an env flag enables an OTLP exporter.
- **Health:** `GET /healthz` (no auth) returns `{ ok, version }` and nothing else.

## 8. Security, privacy, and accessibility

### Security

- The server binds `127.0.0.1` by default. `config.bind` may be set to a Tailscale or LAN address.
- **Auth library:** better-auth (decided 2026-11-23; replaces the earlier single static token). Its tables live in `<dataDir>/auth.sqlite` through the kysely `node:sqlite` dialect, separate from `harness.sqlite`. There is one owner user, created on first start. Sign-up, email/password and social login are disabled; the only way in is pairing.
- **Sessions:** each paired device gets its own better-auth session in an httpOnly, `SameSite=Strict` cookie (Secure when served over https). `/api/*` and the WS upgrade require a valid session. The `bearer` plugin accepts the same session as `Authorization: Bearer` for non-browser clients and tests. Sessions expire and can be listed and revoked (settings in M5).
- **Pairing:** at startup the server prints `http://<bind>:<port>/pair#ott=<one-time-token>` and, from M7, a terminal QR code (`one-time-token` plugin; single use, 5-minute expiry). Each link gets its own owner session, created with a 10-minute expiry; it becomes a full-length session on its first use after verify (better-auth's session refresh), so an unused link leaves nothing that stays valid. Only the server mints tokens: the plugin's generate endpoint rejects HTTP requests. Creating the owner and the pairing session needs better-auth's internal adapter; that use is confined to `features/auth/owner.ts` (see `.plans/libraries.md`). The fragment is never sent in the page request. The pair page posts the token to `/api/auth/one-time-token/verify`, gets a session cookie, and removes the fragment from the URL. `pi-canopy pair` prints a fresh link.
- **Revocation:** `pi-canopy sessions revoke --all` (and the M7 settings page) ends every device session.
- CORS: same-origin only. better-auth `trustedOrigins` lists the served origins. WS checks `Origin` against them before reading the session cookie, which blocks cross-site WebSocket hijacking.
- Agents run real tools on the host. Build bash is unrestricted apart from the push guard. This is the main risk of non-localhost binding; the README warns about it at the top.
- Repo paths must be absolute. There is no path allowlist (Q5, decided 2026-11-24): a paired device is trusted as the owner.
- **Secret files** are hidden from the file viewer (W10.7) even inside the repo: `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, and `id_*` key files (`id_rsa`, `id_ed25519`, and their `.pub` are allowed). The route returns 403 `secret` and the viewer shows "Hidden: this file may contain secrets." `config.files.allowSecrets: true` lifts the rule. Agent tools are not affected.
- Nothing from `auth.json` is ever sent to the client.

### Privacy

- All data stays on the machine. No telemetry.

### Accessibility

- All actions are reachable by keyboard. The Thread actions menu uses the shadcn DropdownMenu (Radix) with focus management.
- Status is shown as text and colour, never colour alone.
- Graph nodes are focusable buttons with `aria-label` "<kind> <title>, <status>". The list view is the accessible alternative to the canvas.
- `prefers-reduced-motion` disables layout animation and edge dashes.

## 9. Migration and rollout

Greenfield. No migration. Milestones, each shippable:

1. **M0 Spike:** workspace scaffold, then the checklist in `.agents/skills/pi-durable/SKILL.md` (harness on SQLite with the pi-canopy `CredentialStore`, fork + `init`, `scanDocuments` at boot, `afterTool` `details` persistence, mid-run `edits`, fork cache key, crash resume). Results go in §11 "Spike results".
2. **M1 Chats:** roots, threads, discuss runs (git-backed read tools, argv `run`), chat view, chat list, multi-tab sync, token auth, context-economy cap, filters, sections, and recall.
3. **M2 Branching:** fork groups, fork, side quest, `propose_threads`, complete, drop, cancel, synthesis turn, `deriveStatus`.
4. **M3 Graph:** React Flow + ELK worker, all interactions, lineage focus.
5. **M4 Build:** queue, worktrees, stacked start points, diff view.
6. **M5 Plans and tracking:** plan cards and Launch (W12), auto-start (FR-12a), tags (FR-11a), Chats and Next (W11), thread links.
7. **M6 Improve and live runs:** the Improve root and page (W13), steer, queue and interrupt (FR-22a), activity grouping (FR-30a).
8. **M7 Polish:** outline, summarize, archive/delete, copy link, run settings, accessibility pass.

## 10. Test plan and acceptance criteria

### Unit (Vitest)

- `deriveStatus`: one test per row of the FR-12 table, plus precedence conflicts (e.g. archived and building).
- `unblocks`: chains, diamonds, done nodes excluded, cycles rejected at write (FR-11, FR-13).
- Fork group settle logic: settles once; cancel drops only unsettled branches; empty group never settles (FR-9).
- Worktree start-point planner: 0, 1, and N dependencies; conflict path (FR-24), using temp git repos.
- Auth: no session, a revoked session, and a valid session (cookie and bearer); a pairing token works once and fails after expiry; sign-up is rejected.

### Integration (Vitest + real pi-durable with in-memory or temp SQLite storage + a fake model provider)

- **AC-1 Crash recovery:** start a discuss run and kill the harness mid-stream. Reopen; the run completes and the transcript has exactly one final answer.
- **AC-2 Fork:** fork at entry k; the child's context contains the parent's entries ≤ k and none after.
- **AC-3 Proposals:** `propose_threads` rerun with the same taskId creates no duplicate plan, and no thread exists before Launch. Launch twice with one requestId creates the branches once.
- **AC-3a Auto-start:** launch a plan with B depending on A. A starts and B is `Waiting on sibling`. When A completes, B gets exactly one first message, also across a server restart between the two.
- **AC-3b Improve:** with `improve.repoPath` set to a temp git repo, Start "add X" in Build mode. One thread appears under the Improve root as a side quest of its HEAD, shows `Build · Queued` or Running, and is listed on `/improve` with `1 message`, in Chats, and in the graph. Reloading the page and pressing Start again with the same `requestId` creates nothing new.
- **AC-3c Busy composer:** during a scripted run with three tool rounds, Steer reaches the model at the next tool round, Queue starts a new turn after the run ends, and Interrupt aborts the run and starts one new run with the message. Each message is delivered exactly once.
- **AC-4 Synthesis:** completing the last open branch submits exactly one synthesis input to the parent, even if completion is retried.
- **AC-5 Build queue:** with cap 2, a third build thread shows `Queued #1` and starts when one finishes; the queue survives restart.
- **AC-6 Build output:** a build thread against a temp repo produces a commit on `pi-canopy/<slug>-<id6>`, and the base branch is unchanged.
- **AC-7 Stacked build:** B depends on A (both build). B's worktree starts at A's branch tip. With two dependencies that conflict, B is `Needs you` and lists the conflicting files.
- **AC-8 Auth:** `/api/*` without a valid session → 401. A WS upgrade with a foreign `Origin` or no valid session is refused.

### Web

- **AC-9 Sync:** two tabs on one thread. A send in tab A streams into tab B within 250 ms (localhost).
- **AC-10 Graph:** a seeded 500-node graph pans and zooms with no frame over 32 ms (Chrome performance trace). Layout runs off the main thread.
- **AC-11 Statuses:** each FR-12 status renders with its label and colour on the card and in the chat list.
- **AC-12 Keyboard:** Thread actions, fork, complete, and graph navigation are all usable without a mouse.

## 11. Open questions and risks

### Open questions (to resolve in M0 or grilling)

- **Q1–Q3** Resolved by grilling: session-scoped `canopy.threads` doc family and `canopy.buildQueue` doc, boot via one `scanDocuments`, rows written by `init` in the creating commit. The M0 spike confirms it.
- **Q4** Resolved (2026-11-24): `about <sha4>` is the root's base commit short SHA, fixed for the root's life.
- **Q5** Resolved (2026-11-24): no repo path allowlist, even when bound beyond localhost. Pairing is the trust boundary (§8).
- **Q6** Resolved: see §12.2 (`ask_user` mode by default).

### Risks

- **R1** Pi Durable is experimental and its API may change. Mitigation: pin exact versions and keep harness boot in `packages/server/src/app/` and shared harness helpers in `packages/server/src/lib/durable/`, so a version bump touches few files.
- **R2** Resolved: pi-canopy's own `CredentialStore` over `~/.pi/agent/auth.json` uses the same `proper-lockfile` lock (30 s stale) as the pi CLI and re-reads inside the lock.
- **R3** Unrestricted build bash on a LAN-reachable server. Mitigation: localhost by default, a token, a loud README warning; Q5.
- **R4** ELK layout quality or speed on wide fan-outs. Mitigation: layout is cached per topology. Fallback is dagre behind the same interface.
- **R5** Stacked builds create long branch chains that are hard to merge. Mitigation: the diff view shows the start point. Merging stays manual.

### Spike results

Filled in by M0. One row per checklist item: result, command, and output excerpt.

**M0 spike, run on 2026-11-23 with Node v26.13.0, pi-durable 1.6.0, and pi-ai 1.6.0.** The tests use the real pi-durable with SQLite storage in a temp directory and a scripted fake provider (`packages/server/src/lib/durable/testing/scripted-provider.ts`, which wraps pi-ai's `fauxProvider`). They use no network and no credentials.

Command: `npx vitest run packages/server/src/lib/durable`. Output: `Test Files 1 passed (1)`, `Tests 10 passed (10)`. It passed 8 times in a row. All tests are in `packages/server/src/lib/durable/m0-spike.test.ts`.

| # | Item | Result | Test | Observed |
|---|---|---|---|---|
| 1 | Harness boots on `openNodeSqliteStorage`; a scripted turn completes | PASS | `M0.1 … completes a scripted turn and stores the assistant message` | `submission.wait` returns `done`. The `AssistantEntry` at `settled.answer` has `model[0].content = [{ type: "text", text: "Paris." }]`. The provider got 1 request. The pi-canopy `CredentialStore` and a real request are not covered here; they are M0.4. |
| 2 | `fork()` with `init` writes the `canopy.threads` row in the creating commit | PASS | `M0.2 … publishes the fork's conversation record and its row in one commit`; `… stores no fork when init throws` | `observeCommits` shows exactly one publication with the fork's `conversation` record, and that same publication has the `canopy.threads` document change for `key = String(fork.id)`. No other publication touches that row. When `init` throws, `fork()` rejects with the error, `scanConversations` lists the same ids as before, and `scanDocuments` finds 0 rows. So no state exists where the fork has no row. |
| 3 | A fresh `Harness.open` lists every thread with one `scanDocuments` | PASS, DIFFERENT-THAN-ASSUMED | `M0.3 … reads every canopy.threads row after reopening the file` | After a close and reopen, one `storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "canopy.threads" })` call (checked with a spy) lists the head, the fork, and the side-quest rows. Different than assumed: `scanDocuments` exists only on `Storage` (`dist/types.d.ts:1232`), not on `Tx`, `Session`, or `Harness`, and it returns `DocumentRecord`s without values. Each row needs one more `storage.document(id, "current")` read (`dist/types.d.ts:1230`). Boot must keep the `Storage` object it passed to `Harness.open`. Helper: `scanSessionFamily` in `@/lib/durable`. |
| 4 | `afterTool` `details` persists on the stored tool-result entry | PASS | `M0.4 … stores the hook's details on the result message and reads them back after reopen` | After reopening, the `pi.tool-result` entry has `model[0].details = { filtered: true, rawBytes: 10 }`, the hook's value, which replaced the tool's own details. `entry.data` is `{ diagnostics: [] }`. The hook's replaced `output` (`FILTERED`) is what the next request sees. |
| 5 | A `write` with `edits` (`ContextEdit` replace), committed mid-run, applies to the next request | PASS | `M0.5 … is placed at the next tool-round boundary and the next request sees the replacement` | The write was submitted while the second tool call was still running. `write.status` is `queued` until the round ends, then `done`. Request 2 saw the raw `call-1` result. Request 3 saw `["[masked: probe output, recall #1]", "GATE"]`. The entry order is `pi.assistant`, `pi.tool-result`, `canopy.mask`, `pi.assistant`. The raw tool-result entry is still stored unchanged. |
| 6 | `beforeCompact { summary }` replaces the summarizer with no model call | PASS | `M0.6 … places the hook's summary with no model call, at the cut keepRecentTokens selects` | Manual `compact()` made 0 provider requests. Setup: `keepRecentTokens: 150`, 3 turns, and 400-character user messages (about 100 tokens each). The hook got `{ reason: "manual", entries: [turn1.input, turn1.answer], firstKept: turn2.input }`. The `pi.compaction` entry has `head = turn2.input` and `data = { reason: "manual" }`. The context is `[compaction, turn2 input, turn2 answer, turn3 input, turn3 answer]`, and its first message is a user message that contains the summary. Durable picks the cut (`selectCut`, `dist/harness/compaction.js:229-253`); the hook cannot. |
| 7 | Crash mid-tool-call, then reopen and `resume()` finishes the run | PASS (both replay modes) | `M0.7 … reruns a replay-safe tool and answers once`; `… gives an unsafe tool an interrupted error result and answers once` | How the crash was simulated: a child process (`testing/crash-child.mjs`) opens the same SQLite file, submits input `requestId: "crash-1"`, and blocks inside the `gate` tool. The parent sends `SIGKILL` once the child prints `STARTED`, so the child gets no clean shutdown. The parent then opens a new Harness on the file, finds the `placed` submission by its request id, calls `resume()`, and waits. `replay: "safe"`: the tool reruns (1 execution), the model sees `GATE-RERUN`, there is 1 final answer, and the provider gets 1 request. `replay: "unsafe"` (the default): the tool does not rerun (0 executions), and the model gets an error result with code `interrupted`: `<harness>\n[error] Tool gate was interrupted and may have partially run\n</harness>`. There is still 1 final answer and the submission is `done`. |
| 8 | `beforeTool { block }`: the model sees the reason as the tool result | PASS, DIFFERENT-THAN-ASSUMED (wording) | `M0.8 … does not run the tool and shows the block reason to the model` | The tool ran 0 times, and the result has `isError: true`. Durable adds a prefix to the reason: the diagnostic is `{ severity: "error", code: "blocked", message: "Tool call blocked: git push is blocked in builds" }`, and the model sees `<harness>\n[error] Tool call blocked: git push is blocked in builds\n</harness>`. |
| — | Fork cache key | See M0.4 below | — | Measured with real providers in M0.4. |

**M0.4 live spike, run on 2026-11-23 with Node v26.13.0, pi-durable 1.6.0, and pi-ai 1.6.0.** Real requests with the user's pi credentials: `createAuthFileCredentialStore` over `~/.pi/agent/auth.json`, `loadModelConfig` over the real `~/.pi/agent` settings and models files, and `createCappedModels`. Storage is SQLite in a temp directory. Models: `anthropic/claude-opus-5-5` (the `defaultModel` in `settings.json`) and `openai-codex/gpt-6-luna` (listed under `providers.openai-codex.modelOverrides` in `models.json`; chosen as the cheapest listed Codex model). Thinking is `off`. All tests are in `packages/server/src/app/spike/m0-live.test.ts` and are skipped unless `PI_CANOPY_LIVE=1`.

Command: `PI_CANOPY_LIVE=1 npx vitest run packages/server/src/app/spike/m0-live.test.ts`. Output: `Test Files 1 passed (1)`, `Tests 4 passed (4)`, `Duration 25.22s`. It ran once. Total spend: 782,316 prompt tokens (input + cache read + cache write; most are cache reads) and 73 output tokens. A backup of `auth.json` was made before the run. Its mtime was `1795434150` before and after the run, so no OAuth refresh happened and the file was not rewritten (both tokens were still valid).

The parent is a generated text of 42,000 words (281,730 characters) with a per-run nonce. It contains no real files. One request on it measured 96.7k tokens on Anthropic and 59.7k on Codex. Each fork is made at the parent's second answer and sends one short follow-up. Fork (a) is the default `fork()`. Fork (b) has a `beforeProviderRequest` hook that sets the body's `prompt_cache_key` to the parent's `pi.provider.sessionId`. Fork (c) has a fork `init` that sets the fork's `pi.provider.sessionId` to the parent's.

| # | Item | Result | Test | Observed (`input` / `cacheRead` / `cacheWrite`) |
|---|---|---|---|---|
| 9a | Harness boots with the pi-canopy `CredentialStore` and capped `Models`; one real Anthropic request | PASS | `M0.4 live: Anthropic › boots with the auth.json CredentialStore and capped Models; one real request succeeds (anthropic/claude-opus-5-5)` | Answer `pong`. Usage 44 / 0 / 0, output 4. `pi.usage.models` has the key `anthropic/claude-opus-5-5`. The capped `contextWindow` is 200,000. `auth.json` was not rewritten. |
| 9b | The same on OpenAI Codex | PASS | `M0.4 live: OpenAI Codex › boots … (openai-codex/gpt-6-luna)` | Answer `pong`. Usage 13 / 0 / 0, output 5. `pi.usage.models` has the key `openai-codex/gpt-6-luna`. `contextWindow` 200,000. `auth.json` was not rewritten. |
| 10a | Anthropic fork cache | PASS, DIFFERENT-THAN-ASSUMED | `M0.4 live: Anthropic › fork cache key: control vs default fork vs payload key vs shared sessionId (anthropic/claude-opus-5-5)` | Parent request 1: 4 / 0 / 96,656. Parent request 2 (control): 4 / 96,656 / 19. Fork (a) default: 4 / 96,675 / 21. Fork (b) payload key: 4 / 96,675 / 21; the hook changed nothing because the Anthropic body has no `prompt_cache_key`. Fork (c) shared session: 4 / 96,675 / 21. All three forks hit the cache fully. Anthropic caches by prompt prefix (`cache_control`). Direct Anthropic does not send the session id at all: the affinity header is set only when `compat.sendSessionAffinityHeaders` is set (`AI/api/anthropic-messages.js:1001-1004`), and threads only when `compat.supportsMessageThreads` is set (`:585`). Neither is set for `claude-opus-5-5`. |
| 10b | Codex fork cache | PASS, DIFFERENT-THAN-ASSUMED | `M0.4 live: OpenAI Codex › fork cache key: … (openai-codex/gpt-6-luna)` | Parent request 1: 59,739 / 0 / 0. Parent request 2 (control): 108 / 59,648 / 0. Fork (a) default: 59,775 / **0** / 0, a full miss. Fork (b) payload key: 59,775 / **0** / 0, a full miss even though the hook replaced `prompt_cache_key` (the hook saw the key and replaced it). Fork (c) shared `sessionId`: 127 / **59,648** / 0, the same hit as the control. |

Which field controls the cache key:

- Durable passes `sessionId: await ensureProviderSessionId(runtime, context)` to pi-ai on every request (`PD/harness/generation.js:152`). The value is the conversation's `pi.provider` doc, `{ sessionId: uuidv7() }`, with fork policy `"initial"` (`PD/harness/provider.js:4-10`), so every fork gets a fresh one. `ProviderDoc` is exported from the package root (`PD/index.d.ts:12`), and a fork's `init` can write it.
- On Codex this one value drives four things: the body `prompt_cache_key` (`AI/api/openai-codex-responses.js:181-183,422`), the WebSocket `session-id` and `x-client-request-id` headers (`:188,1342-1343`; SSE: `:1329-1331`), the cached WebSocket connection, and its connection-scoped `previous_response_id` continuation (`:1159-1190,1203-1207`). The default transport is `auto`, which uses the WebSocket with that continuation (`:196,1203`).
- `beforeProviderRequest` (`PD/harness/types.d.ts:1021`, called through `onPayload`, `PD/harness/generation.js:154`, `AI/api/openai-codex-responses.js:184`) can change only the body. The headers and the connection are built from `sessionId` after it runs (`:188-192`). Fork (b) shows that the body key alone does not get a hit.
- Not proven: whether fork (c)'s hit came from the `session-id` header and prompt-cache routing, or from the WebSocket continuation. Fork (c) ran right after the parent's last request on the same session, so its input extended the continuation baseline exactly, and pi-ai could send only the delta.

What this means for forks in M1:

- **Anthropic:** no action. Default forks already read the whole prefix from cache.
- **Codex:** a default fork pays the whole prefix uncached on its first request (about 60k tokens here). Copying the parent's `pi.provider.sessionId` in the fork's `init` recovers the hit; a `beforeProviderRequest` key does not. M1 should copy the parent's `sessionId` for forks on `openai-codex`, in the same `init` that writes the `canopy.threads` row. The cost of sharing: the parent and all its forks share one WebSocket connection and one continuation slot. pi-ai opens a temporary socket with no continuation when the shared one is busy (`AI/api/openai-codex-responses.js:938-946`), and each request that does not extend the slot's baseline resets it (`:1180-1183`). Before parallel fork groups (M2) rely on this, measure two things: (1) shared `sessionId` with `transport: "sse"`, which has no continuation, to see whether the header and prompt-cache routing alone hit; (2) two forks that send at the same time.

What this means for later milestones:

- **M3 masking:** the masking plan in §6.9 works. A write submission with `edits` can commit mid-run, and it takes effect at the next tool-round boundary, not at once.
- **M3 compaction:** the pi-vcc summary can come from `beforeCompact` with no model call. The cut always comes from Durable's `keepRecentTokens`.
- **Every tool needs a replay decision.** Only tools marked `replay: "safe"` rerun after a crash. The others end with an `interrupted` error, and the run continues.

## 12. Grill decisions

These decisions came out of two grill rounds and override earlier sections.

### 12.1 Storage and safety

- **Delete** only hides a thread: it sets `deletedAt` in `canopy.threads`, aborts the thread's runs, and removes its worktrees. The transcript stays in `harness.sqlite`. The confirm dialog says so.
- **Build guardrails:** a `ToolHooks.beforeTool` hook blocks `git push`, `git remote`, checkout or reset of the base branch, `git branch -D`, and `git worktree` commands. It also blocks write and edit outside the worktree.

### 12.2 Discuss threads

- Read tools (`read`, `ls`, `grep`, written by pi-canopy) read through git at a fixed commit.
- A `run({ argv })` tool calls `execFile` with no shell and an allowlist: git read commands, `rg`, and the root's configured test and typecheck commands.
- `run` uses a per-thread scratch worktree, created on first use, detached at the nearest build ancestor (or base), and removed when the thread settles.

### 12.3 Statuses and flow

- **Needs you** has two modes, resolved global → root → thread. In `ask_user` mode (default) it shows only when the agent calls the `ask_user` tool. In `text` mode every finished turn sets it. Other idle threads show a neutral `Idle`.
- **Complete** shows `Completing…` while the summary runs in the background, then `Done`. A failed summary offers Retry. The summary stays editable after Done.
- **Synthesis** queues behind any active run in the parent, with `requestId = synth:<groupId>:<n>`.
- **Reopen** of a Done branch reopens its group. On re-complete, the parent gets a new synthesis with only the changed summary.
- **Complete or Drop with open children** asks for confirmation, then drops the open descendants.
- **Drafts** stay inert until Start (or Start all). A started thread with open dependencies waits, then runs by itself once they finish.

### 12.4 Builds

- Every build run queues separately. The worktree persists between runs.
- A thread whose dependency gets new commits shows `Behind dep` with an Update action. Nothing updates automatically.
- On a stacked-merge conflict the worktree stays mid-merge. The user clicks "Let agent resolve", or resolves it and clicks "I resolved it". (Replaces the FR-24 abort behaviour.)
- A discuss thread can switch to build, but not back. Afterwards, Discuss in that thread is read-only against its own branch.

### 12.5 Cost and UX

- The Fork dialog shows how many tokens the fork inherits and suggests Side quest above 60k.
- Mobile: chats are phone-first. The graph supports pinch-zoom, tap to open, and the list toggle, but no editing.
- Graph editing: drag from one node to another to add a dependency (cycle-checked); select an edge and press Delete to remove it.

### 12.6 Testing

- A scripted fake pi-ai provider drives the tests, plus one opt-in live smoke test (`PI_CANOPY_LIVE=1`).
- After M1, generate a `verify-pi-canopy` skill that drives the app through agent-browser.

### 12.7 Grill round 3 (2026-11-24)

- **Layout:** no barrel files, sub-feature folders, shared subpath imports, `import/no-cycle` (§6.1). The restructure runs before any new feature work: `shared` first, then `web` and `server` in parallel.
- **Composer Build button** works as W7.1 describes; the disabled "Build mode arrives with the build queue" placeholder goes.
- **Queued build chat** shows the waiting message as a dimmed bubble (W7.2).
- **File links in retired build threads** read the thread's branch (W10.7).
- **Secret files** are hidden from the file viewer unless `files.allowSecrets` (§8).
- **Timing budgets** move to `just bench` (§6.2).
- **Improve** starts in Build (W13.3, unchanged).
- **Colours:** parent breadcrumbs stay muted grey with the current crumb in the foreground colour; `Needs you` stays orange.
