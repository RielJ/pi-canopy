# Outline

The outline lists the conversation's messages (and their headings) so the user can jump to one.
The `Outline` button in the session's header opens it as a sheet from the left, at every width: the
session list has the left column.

## Sub-features

- `outline-list` one entry per user and assistant message, labelled `You` / `AI`.
- `outline-jump` choosing an entry scrolls the transcript to it and marks it current.
- `outline-latest` `Latest` scrolls to the newest message.
- `outline-sheet` the `Outline` button opens the list in a dialog; choosing an entry closes it.

## How to get to it (user POV)

- The `Outline` button in the header of any session, left of its title.

## Driving it with agent-browser

Preconditions:

- A chat with at least two finished messages (messaging.md).

- **Sheet.** `agent-browser find role button click --name "Outline"`. A dialog with heading
  `Outline` lists the entries: `agent-browser get count '[role=dialog] [data-outline-key]'` is ≥ 2.
- **Jump.** `agent-browser find role button click --name "You Hello from the verify run"`. The sheet
  closes; opened again, that entry has `aria-current="location"`.
- **Phone.** `agent-browser set viewport 390 844`, then open the sheet the same way.
- **Close.** `agent-browser press Escape`, then `agent-browser set viewport 1280 900`.
- **Proof.** Journey steps `outline-desktop`, `outline-phone`, screenshots `05-outline-desktop`,
  `08-outline-phone`.

## Gotchas

- `nav[aria-label=Outline]` exists only inside the open sheet.
- Entry names are `You <text>` / `AI <text>`, truncated with `…` in the visible label.
- `Esc` with the sheet open closes the sheet; it does not stop a run.
