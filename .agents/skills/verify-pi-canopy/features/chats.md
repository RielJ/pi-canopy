# Chats

A chat is a root conversation bound to a git repository on the server machine. The chat list at
`/chats` shows every chat with its status; `New chat` opens a dialog that creates one and opens it.

## Sub-features

- `chat-empty` an empty list shows `No chats yet` and a `New chat` button.
- `chat-create` the dialog with a title and an absolute repo path creates the chat and opens it.
- `chat-first-message` an optional first message starts a run right away.
- `chat-bad-repo` a path that is not a git repo shows an inline error on `Repo path`.
- `chat-listed` the new chat appears in the `Chats` list.

## How to get to it (user POV)

- `Chats` in the main navigation, then `New chat` (header or empty state).

## Driving it with agent-browser

Preconditions:

- Paired (see pairing.md). A scratch git repo with one commit, for example
  `git init -b main && git commit --allow-empty -m init` under `mktemp -d`. Record it as
  `SCRATCH_REPO` in `$RUN/state.env` so cleanup removes it.

- **Open the dialog.** `agent-browser find role button click --name "New chat"`. A dialog with
  heading `New chat` and textboxes `Title`, `Repo path`, `Base branch`, `First message` shows.
- **Fill it.** `agent-browser find label "Title" fill "Verify chat"` and
  `agent-browser find label "Repo path" fill "$SCRATCH_REPO"`.
- **Create.** `agent-browser find role button click --name "Start chat"`. The URL becomes
  `/r/<id>/t/<id>`, a toast reads `Started "Verify chat"`, and the `Message text` box shows.
- **Listed.** `agent-browser find role link click --name "Threads"`. A list named `Threads` has a row
  `Verify chat`.
- **Bad repo.** Repeat with `Repo path` = a directory that is not a git repo (the journey uses
  `$SCRATCH_HOME`). `#root-repo` gets `aria-invalid="true"`, the field shows
  `<path> has no .git`, and the dialog stays open. Choose `Cancel`.
- **Proof.** Journey steps `create-chat`, `chat-listed`, `bad-repo-refused`; screenshots
  `02-new-chat-dialog`, `03-chat-created`, `08b-chat-list`, `08c-bad-repo`.

## Gotchas

- `New chat` appears twice on an empty list (header and empty state). `find role button` clicks
  the first; both open the same dialog.
- With the phone outline sheet open, the rest of the page is aria-hidden, so `find role link
  --name "Threads"` fails until the sheet has closed. Wait for `[role=dialog]` to go away.
- The repo path is read on the server, so it must exist on the server machine.
- Creating a chat adds a git worktree under the server's data dir, not inside the repo. Cleanup
  removes both the scratch HOME (data dir) and the scratch repo.
