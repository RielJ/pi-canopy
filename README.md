# pi-canopy

pi-canopy is a web app for running many Pi coding agents on
your own machine, and for keeping track of what they are doing.

A long design or build effort with an agent rarely fits in one chat. A topic splits into
sub-questions, some of them depend on others, some turn into code, and after a day you no longer
know what is open, what is blocked, and what is waiting for you. pi-canopy treats that work as a
tree. A **root** is one topic bound to a git repo. Any conversation can **fork** into branches, a
branch can wait on its siblings, and the **graph** shows every branch with its status. When all
branches of a fork finish, their summaries flow back into the parent conversation.

Agents work in two modes:

- **Discuss** answers, reads code, and proposes plans. It runs at once and never edits files.
- **Build** writes code in its own git worktree, on its own branch, and commits there. Builds wait
  in a queue (2 at a time by default). pi-canopy never pushes, and a feature reaches your
  base branch only through **Merge into base**.

Everything runs on one local server built on
[Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable), so every conversation
survives a crash or a restart, and every open browser tab sees the same live state. It uses the
credentials and default model of your existing `pi` CLI login.

pi-canopy is a personal, single-user project. Its design is modelled on teej_dv's Ship studio
(`.pi/plans/research/reference-app.md`).

## What you can do

The app has five pages, and each one answers a different question.

| Page        | What it shows                                                                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Next**    | What needs you now: threads that ask you a question, failed runs, plans to review, and branches ready to start.                                    |
| **Chats**   | Every conversation, newest first, as an inbox for getting back into one.                                                                           |
| **Graph**   | Each root as a tree of threads, with statuses, dependencies, and the forks between them. Click a node to open its chat.                            |
| **Tracker** | The project's tasks: bugs and questions that you or an agent filed, with their blockers. Start a thread on a task with one click.                  |
| **Improve** | Conversations about changing a project. A driver agent talks a feature through with you, files a task, proposes a plan, and launches its branches. |

Inside a chat you can:

- switch the model for the next message, and switch between Discuss and Build,
- attach images, invoke your pi skills with `/skill:<name>`, and answer the agent's questions with
  buttons and notes,
- review a plan the agent proposes, edit it, and launch its branches,
- open the files the agent mentions, and jump through a long reply with the outline.

pi-canopy also loads your pi extensions and skills from `~/.pi/agent`. Switch each extension on or
off globally or per project in **Settings**.

## Get started

You need:

- Node 24 (the repo uses [fnm](https://github.com/Schniz/fnm)) and pnpm,
- [`just`](https://github.com/casey/just) and git,
- a logged-in `pi` CLI. pi-canopy reads `~/.pi/agent/auth.json` and `~/.pi/agent/settings.json`.

To run pi-canopy from the working tree:

1. Install the dependencies.

   ```sh
   just install
   ```

2. Start the server and the web dev server.

   ```sh
   just dev
   ```

3. Open the pairing link that the server prints at startup. The link pairs your browser and expires
   after one use.
4. Open `http://127.0.0.1:5173`, add a project (any git repo on this machine), and start a chat.

To try the UI without a server, run `just mock`. It serves the web app against mock data.

The server listens on `127.0.0.1` only. To use it from another device on your LAN or tailnet, set
`bind` and `allowedHosts` in `~/.config/pi-canopy/config.json`, then pair that device with a new
link.

## Using pi-canopy on this repo

Run a release of pi-canopy for daily work on pi-canopy itself, and keep building it in the working
tree. The release is a separate copy of a commit, so edits, branch switches and dev servers never
change the server you work in.

### Build a release

```sh
just release          # builds main
just release <ref>    # builds any commit, branch or tag
```

`just release` exports the committed tree with `git archive` (uncommitted files never ship) into
`~/.local/share/pi-canopy/releases/<shortsha>-<YYYYMMDDHHMM>`. It then runs
`pnpm install --frozen-lockfile`, the web build and the typecheck there, writes a `RELEASE` file,
and points `~/.local/share/pi-canopy/current` at the new release. If any step fails, it deletes the
half-built release and leaves `current` unchanged. It keeps the 3 newest releases, plus the current
one and any release a running process uses.

### Run it

```sh
just canopy
```

`just canopy` runs the `current` release on `127.0.0.1:7420` against `~/.local/share/pi-canopy`
with `NODE_ENV=production`. It refuses to start until a release exists. At startup it prints the
release and a pairing link: open the link to pair your browser. Only one server can use a data dir
at a time; a second one exits with `another pi-canopy server (pid N, port P) is using <dir>`.

### Update

Run `just release` again while `just canopy` is running. After the swap, the release script sends
the server `SIGUSR2`:

1. The server waits for running tool calls to finish, so no `bash`, `write` or `edit` is cut off
   halfway. It waits at most `PI_CANOPY_RESTART_WAIT_MS` (default 10 minutes) and logs
   `restart pending: N tool calls running` once a minute.
2. It shuts down. Runs that were streaming a model reply pause.
3. `just canopy` starts the server again from the new `current`. Pi Durable resumes the paused
   runs.
4. Reload the browser tab.

You can also update from the app: **⋯ → Update** builds and installs a release of `main` the same
way.

### Roll back

```sh
just release <older-sha>
```

A rollback is a new release of an older commit, and it updates the same way.

### Dev and test servers

`just server`, `just dev`, `just web` and `just start` run the working tree against
`<repo>/.pi/dev-data` on port 7421, so they never share the release's data or port. Set
`PI_CANOPY_DATA_DIR` or `PI_CANOPY_PORT` to override. The dev data dir starts empty: pair the
browser again and add your projects once. Both servers read the same `~/.config/pi-canopy`
(`config.json`, project settings, the auth secret).

## Develop

The repo is a pnpm workspace with three packages:

| Package           | Contents                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `packages/server` | The Hono server: threads, runs, builds and worktrees, tasks, extensions, and the sync socket. |
| `packages/web`    | The React app: TanStack Router, React Flow with ELK for the graph, streamdown for chat text.  |
| `packages/shared` | Zod schemas for the API and documents, shared by both.                                        |

Code is grouped by feature in `packages/<pkg>/src/features/<name>/`, with tests next to the files
they test. `AGENTS.md` has the layout rules and the commit rules.

Common tasks:

| Command            | What it does                                                          |
| ------------------ | --------------------------------------------------------------------- |
| `just`             | Lists every recipe.                                                   |
| `just check`       | Typecheck, lint, format check, and the folder rules. No tests.        |
| `just test [path]` | Runs all tests, or the tests under one path.                          |
| `just ci`          | `just check`, then all tests. Every commit on `main` passes it.       |
| `just bench`       | The timing budgets, one file at a time, on an otherwise idle machine. |

## Specs

- `.pi/plans/pi-canopy-spec.md`: the main spec, with the workflows, the data model, and the API.
- `.pi/plans/tracker-tasks-spec.md`: tasks, the Tracker, and how Improve uses them.
- `.pi/plans/loop-factory-spec.md`: feature roots and Improve drivers.
- `.pi/plans/libraries.md`: the libraries picked for each area, and why.
