---
name: verify-pi-canopy
description: Drive the real pi-canopy web app in a browser (agent-browser) against `just start-faux` on a throwaway HOME, and return screenshots plus a pass/fail list. Use after M1 to prove a user-facing change end to end with a named journey: core (pairing, a chat on a git repo, streaming, the outline, images), fork (Fork conversation, Split with AI, side quest), lineage (breadcrumbs, Lineage & dependencies, completion and pull), file-viewer (file links and the viewer), pair-dialog (⋯ → Pair a device and its QR code), terminal (a Terminal tab on a real pi host), decisions (decision-mode stepper, markers and receipts on a pi chat), bg-run (a background run's card, graph badge, peek and Compare on a pi chat). Skip for logic a unit test covers.
---

# Verify pi-canopy

Drives the app the way a user does: the server serves the built web app on its own origin, the
browser opens the printed pair link, and every action goes through the UI. The only stand-in is
the model: `just start-faux` (`packages/core/src/app/main-faux.ts`) gives real pi hosts a scripted
model, so runs stream offline with no credentials. It answers "ok", or plays the steps written for
a prompt (`packages/host/src/features/testing/scripted-extension.ts` and `scripted-tree.ts`).

Needs `just`, `agent-browser` (0.38+), `node`, `git`, `curl`, `lsof`. Scripts are in `scripts/`;
paths below are relative to the repo root.

## Launch

```bash
RUN=$(.agents/skills/verify-pi-canopy/scripts/driver.sh launch)
```

What it does:

- Makes `RUN=.pi/verify-runs/<timestamp>/` (evidence) and a throwaway `HOME` under `$TMPDIR`.
- `main-faux.ts` installs the scripted extension in that HOME's `~/.pi/agent` and makes its model
  `s1` pi's default. It refuses to start with your real home directory.
- Picks a free port and runs `HOME=<scratch> PI_CANOPY_PORT=<port> just start-faux` in its own
  process group. The recipe builds `packages/web/dist` first (about 5 s), then starts the server.
- Ready = the log line `"msg":"pair a device"` in `$RUN/server.log` (poll, 120 s timeout).
  The data dir (`canopy.sqlite`, `worktrees/`) starts empty; migrations run on boot.

`$RUN/state.env` records `PORT`, `ORIGIN`, `PGID`, `SCRATCH_HOME`, `BROWSER_SESSION`. Two runs can
go side by side: each gets its own port, HOME, data dir and agent-browser session.

### Keep one instance while fixing

Launching and pairing is most of a journey's time. While you fix what a journey found, keep one
instance and rerun the journey against it:

1. Launch it outside the agent's shell. The Bash tool kills the instance's process group when the
   call returns, so launch through the `service` tool with `keep: true`:
   `RUN=$(.agents/skills/verify-pi-canopy/scripts/driver.sh launch) && echo "$RUN" > /tmp/verify.run && exec tail -f /dev/null`.
   Remove `/tmp/verify.run` first; the run dir is ready once the file holds a path.
2. After each fix, reload only what changed:

   | You changed      | Do this                                                                 |
   | ---------------- | ----------------------------------------------------------------------- |
   | a journey script | nothing                                                                 |
   | `packages/web`   | `bun run --cwd packages/web build` (about 8 s); the server serves `dist` from disk |
   | server or host   | `driver.sh cleanup "$RUN"`, then launch again                           |

3. Rerun with `PI_CHECK_FORCE=1 journey.sh "$(cat /tmp/verify.run)" <name>`. The `pi-check`
   wrapper reuses an earlier result when the command and files look the same, so a rebuilt
   bundle or a relaunched server needs the force.
4. When the journey passes, `driver.sh cleanup "$RUN"` and stop the service.

## Doctor

```bash
.agents/skills/verify-pi-canopy/scripts/driver.sh doctor "$RUN"
```

Read-only. Every line must say `ok`: process group alive, the port's listener is in our process
group, HOME is the scratch dir, `/healthz` ok, `/pair` serves the built `index.html` (not the 503
"run `just build`" page), `/api` without a session is 401, the scripted provider banner is in the log.
Run it first and again whenever something looks off. Never drive an instance doctor fails on, and
never drive a server this run did not launch.

## Drive

Run named journeys. Never improvise a browser session for something a journey covers.

```bash
.agents/skills/verify-pi-canopy/scripts/journey.sh --list            # core fork lineage file-viewer
.agents/skills/verify-pi-canopy/scripts/journey.sh fork              # launch, doctor, run, cleanup
.agents/skills/verify-pi-canopy/scripts/journey.sh "$RUN" core fork  # on a launched instance
```

| Journey       | Spec          | Steps                                                                                                                                                                                                  |
| ------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `core`        | M1            | `pair`, `bad-repo-refused` (Home does not add a plain folder), `add-project`, `create-chat` (New session's first message), `send-stream`, `outline-desktop`, `paste-image`, `image-stored`, `pick-and-remove-image`, `outline-phone`, `chat-listed`, `used-pair-link` |
| `fork`        | W10.4         | `pair`, `add-project`, `setup`, `fork-dialog`, `manual-draft`, `fork-card`, `split-with-ai` (SKIP while its route answers 501 `not_built`), `side-quest`, `open-branch` (from the fork card, else the graph)                                           |
| `lineage`     | W10.1, W10.2  | `pair`, `add-project`, `setup` (three proposed children and two forks), `breadcrumbs`, `phone-neighbours` (at 390 px the header steps to the next agent and back to the list), `lineage-panel`, `unlink-dependency`, `link-dependency`, `cycle-refused`, `sibling-chip`, `complete-sibling`, `card-done`, `pull-prompt`, `pull-summary`, `open-graph`     |
| `file-viewer` | W10.7         | `pair`, `add-project`, `setup`, `file-link` (reply only, not the user message), `open-viewer`, `line-selection`, `copy-path`, `escape-closes` (focus back on the link), `missing-file`, `phone-sheet`                 |
| `pair-dialog` | Pair a device | `pair`, `add-project`, `open-dialog` (⋯ → Pair a device), `loopback-warning`, `qr-visible`, `fresh-link`, `link-pairs` (the dialog's link pairs a new session), `phone-fit` (375px); see `features/pairing.md`             |
| `terminal`    | Terminals     | `pair`, `add-project`, `new-session` (its first message starts it; the list marks it), `confirm-card` (an extension's confirm dialog in the card stepper, answered Yes), `switch-model` (s1 → s2), `reload` (session, transcript and model kept), `resume-saved` (a session pi saved in a terminal goes on from All sessions), `phone` (`journeys/terminal.sh`) |
| `decisions`   | Decision mode (S42c) | `pair`, `add-project`, `stepper` (a new chat's confirm card replaces the composer), `marker` (one-line marker after the last row), `write-instead` (composer and "1 waiting on you", Review reopens), `answer` (Yes: receipt, tool resumes), `phone` (stepper fits 390 px) (`journeys/decisions.sh`) |
| `bg-run`      | Background runs (S42b) | `pair`, `add-project`, `card` (the scripted `plan_multi` call becomes a run card with two member rows; status line segment), `graph-badge` (`plan_multi n/2` on the node's graph card), `peek` (Plan B's transcript, then its Prompt tab), `compare` (both outputs once the members exit), `settled` (card reads 2 done; status line lets go), `phone` (card fits 390 px) (`journeys/bg-run.sh`) |
| `pi-tree`     | Trees on pi   | `pair`, `add-project`, `grow` (the HEAD's children on the graph), `approval` (a write outside the worktree asks on a card), `head-dock` (the HEAD answers it from its dock), `approve`, `discuss-edit` (a Discuss child moves into its worktree), `head-report`, `changes` (the HEAD's Changes groups the landed files by node), `fork`, `review` (a comment from the HEAD's Changes survives a reload and reaches its node as a review card) (`journeys/pi-tree.sh`) |
| `graft`       | Review gate   | `pair`, `add-project`, `build-tree` (a chat moved to Build proposes two children; both finish), `approve` (Changes offers Approve, then Graft), `graft` (the toast says so, and git has both files on `main`) (`journeys/graft.sh`) |
| `panes`       | Terminals     | `pair`, `add-project`, `split` (a second session starts beside the first), `bounded` (each pane scrolls in its own height), `move` (`Ctrl-a h` moves focus, URL and typing), `zoom`, `reload` (panes and focus come back), `phone-rows` and `phone` (390 px shows one pane), `close` (`journeys/panes.sh`) |
| `shell`       | Terminals     | `pair`, `add-project`, `open` (New shell here opens a pane and starts nothing), `run` (the first key starts it), `restart` (a loop goes on through a server restart), `phone`, `close` (asks, then ends the command) (`journeys/shell.sh`) |
| `pin`         | Sign-in       | `ask` (with an https `publicUrl` and a PIN set by `canopy pin`, 127.0.0.1 shows the PIN box), `wrong`, `right`, `reload` (the plain cookie holds), `phone` (`journeys/pin.sh`) |
| `setup`       | Project setup | `pair`, `add-project`, `steps` (Harness, Skills, Extensions), `agent` (the setup agent's lint proposal is accepted into the field; its own write is refused), `detected` (the test script and the ignored `.env` come filled in; the summary shows), `in-settings` (Settings holds the same values), `worktree` (a chat moved to Build has `.env` copied and the install run). Once per instance: setup is answered once (`journeys/setup.sh`) |
| `restart`     | Server stops  | `pair`, `add-project`, `approval` (a write outside the project folder asks on a card), `run-restart` (a running turn goes on in the open page after `SIGUSR2`), `run-crash` (the same after `SIGKILL`), `approval-kept` (the card still waits, and approving it runs the call) |
| `always-allow` | Always allow | `pair`, `add-project`, `card` (a read outside the worktree names the folder it would allow), `always` (one answer lets the next read there run without a card), `settings` and `remove` (the folder is listed, and can be removed) (`journeys/always-allow.sh`) |
| `session`     | A session     | `pair`, `add-project`, `commands` (`/` lists the extension's command, `/model` and `/compact`), `command-dialog` (the command asks on a card, and Yes lets it go on), `compact`, `model`, `move-to-worktree` (⋯ moves the session to a worktree; it keeps its messages and answers there) |
| `scroll`      | A session     | `pair`, `add-project`, `history` (a long session), then real wheel steps up, 3 to 120 px each, that must stay where the reader left them: `finished`, `opening`, `card` (a card in place of the composer), `streaming` (the text never jumps back) and `panes`; `opens-at-end`, `follows` and `follows-again` check the end still holds; `list-*` swipe the session list, with 44 agents in one session, with a finger at 390 px, and scroll it in its column at 1280 px (`journeys/scroll.sh`; wheel and touch input come from `wheel.ts`) |
| `files`       | Side panel    | `pair`, `add-project`, `open` (a Build session's Files tab), `appears` (a file made outside a turn is listed with nothing clicked), `diff` (its open diff takes the next edit) (`journeys/files.sh`) |
| `retry`       | Failed turn   | `pair`, `add-project`, `failed` (the turn shows its reason and Retry), `goes-on` (Retry starts a turn in the same session, and it answers) (`journeys/retry.sh`) |
| `hand-over`   | Agents        | `pair`, `add-project`, `waits` (Page stays a draft while Colours runs), `owes` (both panels name the thing), `handed-over` (the open panel says so without a reload, and Page starts with the text), `phone` (`journeys/hand-over.sh`) |

- No name runs `core`. Several names run in one instance; each journey starts a new browser and
  pairs it with a fresh link.
- Every journey works in one project, the scratch repo (`$SCRATCH_REPO`, in the throwaway HOME).
  The first journey adds it on Home (`/`); later ones reuse it (`add-project` PASS).
- Without `$RUN` the script launches its own instance, runs doctor (stops if it fails) and cleans
  up at exit; `KEEP_RUN=1` keeps it. With `$RUN` it drives that instance and leaves it running.
- An unknown name exits 2 and lists the journeys.

Output: one line per step, `PASS|FAIL|SKIP  <journey>/<step>: <detail>`, then a total per
journey. The script never stops at the first failure. A step whose earlier step failed is `FAIL`
(`not run: needs <step>`). `SKIP` means the UI for the step is not in this build, or its route
answers 501 `not_built`; it is never a pass. Exit 0 = no FAIL, 1 = a step failed, 2 = usage.

### Asking another agent to run one

Browser journeys share the browser conflict group, so builders do not run them directly. Name a
journey in `request_test`, never free text:

```
request_test({"test": ".agents/skills/verify-pi-canopy/scripts/journey.sh fork"})
request_test({"test": ".agents/skills/verify-pi-canopy/scripts/journey.sh lineage file-viewer"})
```

If no journey covers the change, add steps to the closest journey (or a new named one) in
`scripts/journey.sh` and request that, rather than asking for an ad-hoc browser session.

### Time limits

Every `agent-browser` call goes through `with_timeout` in `driver.sh` (`gtimeout`, else GNU
`timeout`, else a perl fallback, since macOS has no `timeout`). It kills the call's whole process
group. Limits, in seconds, from the environment: `AB_TIMEOUT_S` (default 30) per command,
`AB_SHOT_TIMEOUT_S` (default 20) per screenshot attempt. A failed screenshot ("CDP command timed
out: Page.captureScreenshot") is retried once; a second failure is a `FAIL shot-<name>` row
(`screenshot-timeout` or `screenshot-error`) and the journey goes on. Never call `agent-browser`
without a limit; source `driver.sh` and use `ab`/`ab_shot`.

### By hand

For one feature outside a journey, follow its file under `features/` with the run's browser
session:

```bash
source .agents/skills/verify-pi-canopy/scripts/driver.sh; load "$RUN"   # sourcing runs nothing
.agents/skills/verify-pi-canopy/scripts/driver.sh pair "$RUN"     # opens the printed link
ab find role button click --name "New chat"                       # agent-browser, 30 s limit
.agents/skills/verify-pi-canopy/scripts/driver.sh shot "$RUN" my-step   # $RUN/my-step.png
```

Handles: use `find role|label …` with the accessible names in the feature files (`Find a project or a folder`,
`Add project`, `Finish later`, `New chat`, `First message`, `Message text`, `Send`, `Outline`,
`Thread actions`). New chat is only a composer: it starts the chat in the current project, and
`First message` becomes the title until the server renames it.
Snapshot refs (`@e12`) change between snapshots; do not script with them.

## Evidence

- `$RUN/<journey>/results.tsv`: one row per step (`step`, `PASS|FAIL|SKIP`, observed detail).
- `$RUN/summary.tsv`: every row of every journey on this run, with a `journey` column.
- `$RUN/<journey>/NN-<name>.png`: the state after each action (core: 01-paired … 09-used-pair-link).
- `$RUN/server.log`: the server's pino log, including the scripted banner and the pair link.

Proof standards:

- Go through the UI. The only HTTP calls the journeys make themselves are fetches from the
  page: to show the paired cookie works, find the project id, and see whether a route is built.
- A step proves the action and the resulting state: part one of a reply showed before part two
  existed (streaming, not just the final text), the sent message still shows its image after a
  reload (stored, not just in the composer).
- The scripted model is a stand-in only behind the provider boundary. Everything else
  (better-auth, core, the pi hosts, git worktree, sync socket, web build) is the real code.
- A real-provider run is not covered: it needs real credentials in the scratch HOME's
  `~/.pi/agent/auth.json` and `just start`. Say so when a change depends on a real model.

## Cleanup

```bash
.agents/skills/verify-pi-canopy/scripts/driver.sh cleanup "$RUN"
```

Closes the run's agent-browser sessions (the main one and its `-used` and `-pair-dialog`
sessions), sends SIGTERM to the recorded process group (SIGKILL after 10 s), stops the pi hosts
recorded in the run's `data/pi/hosts/*.json`, removes the scratch HOME and scratch git repo, and checks the port is free. `$RUN` (screenshots, results, log) stays.
Run cleanup after a failed run too.

A browser daemon still alive after `close` is killed with its Chrome. `agent-browser close` run
under a different `AGENT_BROWSER_SOCKET_DIR` than the session was opened with reports success
and closes nothing, so cleanup finds the daemon by the `AGENT_BROWSER_SESSION` in its
environment, not by its socket. Cleanup exits 1 if a daemon survives. `driver.sh launch` also
closes browsers left by earlier runs of this checkout whose server is gone (a run killed before
its cleanup). Nothing is killed by process name alone.

Pi hosts run in their own process groups and outlive the server, so that runs survive a restart.
Cleanup checks each recorded pid's command line for this run's data dir before it stops it, and
exits 1 if a host on that data dir is still running. `driver.sh launch` does the same for earlier
runs of this checkout whose server is gone.

`scripts/test-browser-cleanup.sh` checks both paths with real browsers (about 25 s). Run it after
changing cleanup.

## Features

The map is in [`features/README.md`](features/README.md): pairing, chats, messaging, outline,
images. When a change adds or moves a user path, update the matching file.
