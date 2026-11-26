# pi-canopy verification map

The maintained source for verifying pi-canopy's user-facing behavior. Read this index before
driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- An instance from `scripts/driver.sh launch`: `just start-faux` on a throwaway HOME, a free port,
  empty data dir. `driver.sh doctor "$RUN"` prints `doctor: ok`.
- `source "$RUN/state.env"; export AGENT_BROWSER_SESSION="$BROWSER_SESSION"` in the shell that
  drives the browser.
- Desktop viewport 1280×900 unless a step says phone (390×844).
- Never drive an instance this run did not launch.

## Driving conventions

- Prefer `agent-browser find role <role> <action> --name "<name>"` and `find label "<label>"`.
  Do not script with snapshot refs (`@e12`); they change between snapshots.
- Wait by polling a page condition with a timeout (`journey.sh` has `wait_js`), never a bare sleep.
- The faux model answers every request with
  `Faux reply. You said: "<text>". Images received: <n>. This answer streams …`, at about
  120 characters a second.

## Proof and skip reporting

- Capture the action and the resulting state: a screenshot after each step, plus the observed
  value in `<journey>/results.tsv` (all journeys: `summary.tsv` in the run directory).
- For a mutation, prove it from a second view: the reply counts the image the server got; the
  chat list shows the chat the dialog created.
- A step whose precondition is missing is a FAIL with the reason. `SKIP` is only for a step whose
  UI is not built yet; it carries the reason and is counted apart from `PASS`, never as one.
- Do not report an entry point as verified through a different one (a picked file does not prove
  paste).

## Feature entry contract

Each feature file starts with an H1 and one paragraph on the user-visible behavior, then four H2
sections in this order: `Sub-features`, `How to get to it (user POV)`,
`Driving it with agent-browser` (starts with `Preconditions:`), `Gotchas`.

## Features

- [Pairing](./pairing.md): open the printed link, get a session; a used or bad link shows why.
- [Chats](./chats.md): create a chat on a git repo; it appears in the list.
- [Messaging](./messaging.md): send a message; the reply streams in.
- [Outline](./outline.md): jump through the conversation from the sidebar or the phone sheet.
- [Images](./images.md): paste, pick, or drop an image into the composer and send it.

Scripted journeys (`scripts/journey.sh --list`) cover these features plus fork, lineage and the
file viewer. `SKILL.md` describes each journey; there is no feature file for those three yet.
