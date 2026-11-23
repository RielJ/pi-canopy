---
name: verify-pi-canopy
description: Drive the real pi-canopy web app in a browser (agent-browser) against `just start-faux` on a throwaway HOME, and return screenshots plus a pass/fail list. Use after M1 to prove a user-facing change end to end: pairing, creating a chat on a git repo, sending a message and watching it stream, the outline, pasting an image into the composer. Skip for logic a unit test covers.
---

# Verify pi-canopy

Drives the app the way a user does: the server serves the built web app on its own origin, the
browser opens the printed pair link, and every action goes through the UI. The only stand-in is
the model: `just start-faux` registers pi-ai's faux provider as the only provider, so runs stream
offline with no credentials. Each faux reply echoes the newest user text and counts its images
(`packages/server/src/app/main-faux.ts`), which proves what reached the model.

Needs `just`, `agent-browser` (0.38+), `node`, `git`, `curl`, `lsof`. Scripts are in `scripts/`;
paths below are relative to the repo root.

## Launch

```bash
RUN=$(.agents/skills/verify-pi-canopy/scripts/driver.sh launch)
```

What it does:

- Makes `RUN=.pi/verify-runs/<timestamp>/` (evidence) and a throwaway `HOME` under `$TMPDIR`.
- Writes `$HOME/.pi/agent/settings.json` = `{ "defaultProvider": "faux", "defaultModel": "faux-1" }`
  in that throwaway HOME. `main-faux.ts` refuses to start with your real home directory.
- Picks a free port and runs `HOME=<scratch> PI_CANOPY_PORT=<port> just start-faux` in its own
  process group. The recipe builds `packages/web/dist` first (about 5 s), then starts the server.
- Ready = the log line `"msg":"pair a device"` in `$RUN/server.log` (poll, 120 s timeout).
  Data (auth.sqlite, harness.sqlite) starts empty; migrations run on boot.

`$RUN/state.env` records `PORT`, `ORIGIN`, `PGID`, `SCRATCH_HOME`, `BROWSER_SESSION`. Two runs can
go side by side: each gets its own port, HOME, data dir and agent-browser session.

## Doctor

```bash
.agents/skills/verify-pi-canopy/scripts/driver.sh doctor "$RUN"
```

Read-only. Every line must say `ok`: process group alive, the port's listener is in our process
group, HOME is the scratch dir, `/healthz` ok, `/pair` serves the built `index.html` (not the 503
"run `just build`" page), `/api/threads` without a session is 401, the faux banner is in the log.
Run it first and again whenever something looks off. Never drive an instance doctor fails on, and
never drive a server this run did not launch.

## Drive

The full M1 journey, one command. Steps: `pair`, `create-chat`, `send-stream`, `outline-desktop`,
`paste-image`, `image-reaches-model`, `pick-and-remove-image`, `outline-phone`, `chat-listed`,
`bad-repo-refused`, `used-pair-link`.

```bash
.agents/skills/verify-pi-canopy/scripts/journey.sh "$RUN"
```

It prints `PASS|FAIL  <step>: <detail>`, writes `$RUN/results.tsv`, takes one screenshot per step,
and exits 1 if any step failed. It does not stop at the first failure.

For one feature, follow its file under `features/` with the run's browser session:

```bash
source "$RUN/state.env"; export AGENT_BROWSER_SESSION="$BROWSER_SESSION"
.agents/skills/verify-pi-canopy/scripts/driver.sh pair "$RUN"     # opens the printed link
agent-browser find role button click --name "New chat"
.agents/skills/verify-pi-canopy/scripts/driver.sh shot "$RUN" my-step   # $RUN/my-step.png
```

Handles: use `agent-browser find role|label …` with the accessible names in the feature files
(`New chat`, `Title`, `Repo path`, `Start chat`, `Message text`, `Send`, `Outline`). Snapshot
refs (`@e12`) change between snapshots; do not script with them.

## Evidence

- `$RUN/results.tsv`: one row per step, `PASS` or `FAIL`, with the observed detail.
- `$RUN/NN-<step>.png`: the state after each action (01-paired … 08c-bad-repo, 09-used-pair-link).
- `$RUN/server.log`: the server's pino log, including the faux banner and the pair link.

Proof standards:

- Go through the UI. The only HTTP call the journey makes itself is `fetch("/api/threads")`
  from the page, to show the paired cookie works.
- A step proves the action and the resulting state: "reply grew through N lengths" (streaming
  seen, not just the final text), "Images received: 1" (the image reached the model, not just the
  composer).
- The faux model is a stand-in only behind the provider boundary. Everything else (better-auth,
  Durable, git worktree, sync socket, web build) is the real code.
- A real-provider run is not covered: it needs real credentials in the scratch HOME's
  `~/.pi/agent/auth.json` and `just start`. Say so when a change depends on a real model.

## Cleanup

```bash
.agents/skills/verify-pi-canopy/scripts/driver.sh cleanup "$RUN"
```

Closes the run's agent-browser session, sends SIGTERM to the recorded process group (SIGKILL after
10 s), removes the scratch HOME and scratch git repo, and checks the port is free. It never kills
by process name. `$RUN` (screenshots, results, log) stays. Run cleanup after a failed run too.

## Features

The map is in [`features/README.md`](features/README.md): pairing, chats, messaging, outline,
images. When a change adds or moves a user path, update the matching file.
