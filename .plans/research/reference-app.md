# Reference app: teej_dv's Ship studio

pi-canopy copies this app. This note records what each page is for, read from screenshots, and what we take, improve or leave out. Facts that come straight from a screenshot are marked **seen**. Readings of how it works are marked **guess**.

Screenshots (2026-11-26, local only): chat with sidebar `pi-clipboard-2d3d2353…`, Chats `169a9d22…`, Tracker `dc37b0b5…`, Add graph root `44cee919…`, a chat after Start root `caf6f872…`, Improve `3a6fee2d…`. Earlier rounds are cited in the spec (W10–W13).

## 1. The model underneath

The app is built for one project, "Ship" (a language and its std library). It has two kinds of objects. Every page is a view over one or both.

| Object | What it is | Where it lives |
|---|---|---|
| **Task** | A unit of work: a **bug** or a **question** (design question). It has a slug id, tags, a state and dependencies. | **guess:** Markdown files in the repo, `tasks/questions/<id4>-<slug>.md` and `tasks/bugs/…`. **seen:** a tool row `read tasks/questions/c6fd-hot-swap-and-unimplemented-breakpoints.md`, a command `just tasks check`, and the dialog text "files a task via `just tasks`". |
| **Thread** | A conversation with an agent. It is a HEAD (root), a branch of a fork, or a draft. It has a mode (Discuss or Build), a model and an execution mode. | The app's own store. |

**guess:** a thread works *on* a task. The agent files tasks while it talks ("Filed *Hot reloading, hot swapping…*" is a link in the reply, **seen**), and a graph root can start *from* a task ("From tracker" tab, **seen**). Tasks outlive conversations. Conversations are how the work on a task happens.

This is the main difference from pi-canopy today. We have only threads; our Tracker rows were threads, so folding Tracker into Chats was natural. In Ship, Tracker and Chats list different objects.

## 2. Nav

**seen:** `Next · Tasks · Chats · Graph · Tracker · Improve · ⋯`, each with an icon. Badges on Next (25–30), Chats (1) and Graph (25–32). The page title sits at the top left, not in the nav.

**guess** at the badges:
- Next: count of things that need the user (its whole list).
- Chats: unread or Needs-you conversations. It's small (1), so it's probably "a reply arrived that you haven't seen".
- Graph: live or open threads across roots (running plus waiting).

## 3. Pages

### Next
Not in these screenshots. Spec W11.2 covers our version: one ranked queue of what needs the user.

### Tasks
Not in these screenshots. **guess:** the raw task files: a list or editor for `tasks/`. In the Improve list, one request says *"regarding 'task' page - i don't like it."*, so the author isn't happy with it either. We leave it out (spec §2).

### Chats: the conversations
**seen** (`169a9d22`):
- "42 chats" count at the top left and an orange round **+** at the top right. No search, no filters.
- Rows: bold title, `N messages` under it, and chips on the right: `Branch` for a non-root, a status chip (`Building`), and `0/3 branches` on a root that has forked.
- Order looks like recent activity.

Purpose: get back into a conversation. It's an inbox and nothing more.

### Tracker: the backlog of tasks
**seen** (`dc37b0b5`):
- Summary line: `18 bugs · 145 questions · Refreshing…`, with a refresh button. **guess:** it reads the files from disk, so it refreshes rather than streaming.
- A full-width search: "Filter 163 items by id, title, tag, or agent". *Agent* means a task can be claimed by an agent.
- Kind and state chips with counts: `All · 163`, `Bugs · 18`, `Questions · 145`, `Ready · 152`, `Taken · 4`, `Waiting · 7`. The counts add up: bugs + questions = 163, ready + taken + waiting = 163.
  - **Ready**: nobody has it and nothing blocks it.
  - **Taken**: claimed by a thread or agent.
  - **Waiting**: blocked by another task.
- A tag row with counts in monospace, scrolling sideways: `#types · 60`, `#runtime · 25`, …
- Grouped by kind: `BUGS · 18`, then questions.
- Row: kind label (`bug`) on the left, the title as a full sentence that states the problem ("A chain of ++ copies every intermediate string"), and a meta line with `slug-id · tag · tag`. On the right, a graph button.

Purpose: what work exists, what kind it is, and what can be picked up. It's the project's issue tracker, owned by the repo, not by the chat app.

### Graph: threads as a DAG, per root
**seen** (`44cee919`):
- A full-width root picker, `Maps and sets in Std · 12` (title and thread count), then a list button, a filter button and an orange **+**.
- Cards: `THREAD`, title, `discuss · gemini-4-neon`, `unblocks N` in the accent colour, and a status chip in the corner (`you` = Needs you). The edges are orange.
- **Add graph root** dialog:
  - Tabs: **New root** | **From tracker**.
  - Execution: **Queued** | Off-queue | Worktree.
  - Task type: **Auto** | Design question | Bug.
  - "What do you want to work on?" in a large textarea. Placeholder: "Describe the feature, design question, or problem. The agent will research Ship, check existing tasks, file a new task & dependencies, and propose how to split it…"
  - Help text: "Starts a root node in Discuss mode (parallel, off-queue). The agent researches Ship, files a task via `just tasks`, auto-links existing blockers, and can ask how you want to split."
  - **Start root node** and Cancel. No title field: the agent names the root.

**seen** (`caf6f872`), right after Start:
- Header: the title is the first line of the prompt, cut with `…` ("Let's talk hot reloading / hot swapping / breakpoints from unimplemente…"). Meta line: `gemini-4-neon · Discuss · parallel · new work stream`.
- The agent's work collapses to `Earlier · 32 thoughts · 70 tool calls`. The recent steps show one per row: a tool row `read tasks/questions/…md`, a thinking header with its duration (`Refining Markdown Content 12s`), and a grouped row `1 edit, 1 command c6fd-…md, just tasks check +35 −1`.
- The result: "Filed *Hot reloading, hot swapping, and unimplemented breakpoints for the tasks CLI*", a link to the new task.
- Live status under the transcript: `Writing · 74 calls` in the accent colour.
- The composer while it runs: "Steer, queue, or interrupt…", image, `Discuss`, `± 1 file` (files changed), then **Stop**, a segmented **Interrupt | Queue | Steer** (Steer is primary), and `⋯`.

Purpose: plan and run the work. A root starts as a research turn that turns a fuzzy request into tasks and a split.

### Chat
**seen** (`2d3d2353`):
- The header has a back arrow, breadcrumbs (`HTML as typed Std data › Attribute Value Types › **Human-facing text…**`) and the meta line `gemini-4-neon · Discuss · parallel`.
- A left sidebar titled **Graph**, with a graph button and a collapse button:
  - **ANCESTORS**: each ancestor, linked.
  - **SIBLINGS 0/3**: the current one highlighted in orange; the count is Done/total.
  - **CHILDREN 0/0**.
  - **Outline**: the headings of the current reply. The section in view is orange.
  - **↓ Latest**.
- Code blocks have highlighting (tree-sitter-like colours) inside a bordered panel.
- Composer: placeholder `Discuss (parallel, off-queue)…`, image, `Discuss`, then **Build**, **Done**, **Send** (primary), `⋯`.

### Improve: change the studio itself
**seen** (`3a6fee2d`):
- A big composer at the top: "What should change in the studio or life?", an image button, and **▷ Start**.
- Below, a list of requests: the title is the first line of the request, cut ("we should:", "i noticed i only have "stop", "interrupt" and "steer" options when a mo…"), with `N messages`. No status chips.
- The requests are about the app itself: page titles, thinking traces, a way to add a root by hand, an options dropdown, a table of contents in chats.

Purpose: a feedback inbox for the tool. "or life" says it's also a personal scratchpad. It isn't about Ship.

## 4. How the pages divide the work

| Page | Object | Question it answers |
|---|---|---|
| Next | threads and tasks | What needs me now? |
| Tasks | task files | (raw editing; the author dislikes it) |
| Chats | threads | Where was I talking? |
| Graph | threads, one root | How is this effort split, and what blocks what? |
| Tracker | tasks | What work exists, and what can be picked up? |
| Improve | threads on the studio repo | What should the tool itself do better? |

## 5. What to take, improve, or leave

### Take
1. **Agent-named roots with no form.** One textarea and Start. The help text says what the agent will do. (In progress: the `new-thread-*` builders.)
2. **Task type on a new root** (Auto, Design question, Bug). It changes the research prompt and the label on the row.
3. **Steer, Queue, Interrupt, Stop** in the composer while a run is live. (We have this: `chat/composer/when-busy-toggle.tsx`.)
4. **`Earlier · N thoughts · M tool calls`** plus grouped tool rows with `+a −d`. (We have the grouping: `chat/transcript/activity*.ts`. Check the diff stats.)
5. **`± N files`** chip in the composer, opening the files the thread changed.
6. **Graph sidebar in the chat**: ancestors, siblings n/m, children n/m, outline, Latest. (We have lineage and outline. Check that they are one sidebar.)
7. **`unblocks N`** on graph cards, and the `0/3 branches` chip on roots in lists.
8. **Tracker counts that add up** (kind chips and state chips over the same total) and tag chips with counts.

### Improve on
1. **Titles.** Ship's titles are the cut first line ("we should:"). We let the model write the title after the first message. (Decided; being built.)
2. **Search everywhere.** Ship's Chats and Improve have no search. Ours has one search field, used by every list.
3. **Status on every list.** Ship's Improve rows have no status. Ours show the status chip.
4. **Live, not "Refreshing…".** Our lists stream over the WebSocket.
5. **Phone layout.** Ship is desktop-first. Ours must work on a phone (sidebars become sheets).
6. **One composer** for New chat, New root and Improve, with the same left-side controls. (Decided; being built.)
7. **Tasks page.** The author dislikes his. Don't build a raw task editor. Show tasks in the Tracker and the chat instead.

### Open: decide before building
1. **Do we add a Task object?** Ship's Tracker lists tasks, not threads, and those tasks are files in the repo that the agent writes. We folded Tracker into Chats because our only object is the thread. Options:
   - a. Keep threads only, and put Ship's task fields on the thread (kind bug/question, Ready/Taken/Waiting from status and dependencies). Chats stays the one list. This is what we have, plus a `kind`.
   - b. Add tasks as files in the project repo (like `just tasks`), have the agent file and link them, and bring the Tracker back as a list of tasks with "From tracker" on new roots.
   - c. Add tasks as app data (not files), with the same Tracker.
2. **Execution "Worktree".** Ship has three execution modes: Queued, Off-queue and Worktree. **guess:** Queued and Off-queue share the main checkout, and only Worktree isolates. We always use a worktree for Build, so we have two modes. Keep two unless the main-checkout case matters.
3. **What Improve is for.** Ship's Improve changes the studio itself. Ours (W13 plus the feature-roots work) turns a feature conversation into roots and branches. Decide whether ours stays project work or becomes a tool-feedback inbox like Ship's.
