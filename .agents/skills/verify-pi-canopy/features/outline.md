# Outline

The outline lists the conversation's messages (and their headings) so the user can jump to one.
On a wide screen it is a sticky sidebar named `Outline`; on a phone an `Outline` button above the
composer opens it as a sheet from the left.

## Sub-features

- `outline-list` one entry per user and assistant message, labelled `You` / `AI`.
- `outline-jump` choosing an entry scrolls the transcript to it and marks it current.
- `outline-latest` `Latest` scrolls to the newest message.
- `outline-sheet` on a phone, the `Outline` button opens the same list in a dialog.

## How to get to it (user POV)

- Desktop (≥ 1024 px wide): the left sidebar of any chat.
- Phone: the `Outline` button just above the composer.

## Driving it with agent-browser

Preconditions:

- A chat with at least two finished messages (messaging.md).

- **Sidebar.** At 1280×900, `nav[aria-label=Outline] [data-outline-key]` count is ≥ 2. Run
  `agent-browser get count 'nav[aria-label=Outline] [data-outline-key]'`.
- **Jump.** `agent-browser find role button click --name "You Hello from the verify run"`. That
  entry gets `aria-current="location"`.
- **Phone sheet.** `agent-browser set viewport 390 844`, then
  `agent-browser find role button click --name "Outline"`. A dialog with heading `Outline` lists
  the same entries: `agent-browser get count '[role=dialog] [data-outline-key]'`.
- **Close.** `agent-browser press Escape`, then `agent-browser set viewport 1280 900`.
- **Proof.** Journey steps `outline-desktop`, `outline-phone`, screenshots `05-outline-desktop`,
  `08-outline-phone`.

## Gotchas

- Below 1024 px the sidebar is hidden (`lg:` breakpoint); `nav[aria-label=Outline]` exists only
  inside the open sheet.
- Entry names are `You <text>` / `AI <text>`, truncated with `…` in the visible label.
- `Esc` with the sheet open closes the sheet; it does not stop a run.
