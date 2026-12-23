# Sessions

A session is a main pi conversation in a project. `Terminals` lists the open ones with their agents
nested below; `All sessions` also has the archived ones and the sessions pi saved in a terminal.
The old `/chats` address opens `All sessions`.

## Sub-features

- `create-chat` New session's first message starts the session and opens it.
- `chat-listed` the session is a row in `All sessions`.
- `resume-saved` a session pi saved in a terminal opens with its messages and goes on.

## How to get to it (user POV)

- `Terminals` in the main navigation, then `New session` (+) or `All sessions` (the clock).

## Driving it with agent-browser

Precondition: paired (see pairing.md), with a project. The journeys add the scratch repo.

- **Start.** Open `/p/<projectId>/terminal/new`, fill `First message`, choose `Send`. The URL becomes
  `/p/<projectId>/r/<id>/t/<id>`, a toast reads `Started “<title>”`, and `Message text` shows.
- **Listed.** The current row of the `Sessions` navigation is the session. Choose `All sessions`: the
  list under that heading has its row.
- **Proof.** Journey `core`: `create-chat`, `chat-listed`. Journey `terminal`: `new-session`,
  `resume-saved`, `phone`.

## Gotchas

- With the phone outline sheet open, the rest of the page is aria-hidden, so `find role link` fails
  until the sheet has closed. Wait for `[role=dialog]` to go away.
- Below 1024 px the `Sessions` list is its own page at `/terminal`; a session does not show it.
- A session in Discuss works in the project folder. Moving it to Build makes a worktree.
