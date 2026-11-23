# Images

The composer takes images three ways: paste into the message box, drop anywhere on the chat, or
`Attach images`. Attached images show as thumbnails under `Attached images` with a remove button,
are sent with the message, and show in the user bubble.

## Sub-features

- `img-paste` pasting an image file into `Message text` attaches it.
- `img-pick` `Attach images` opens the file picker; a picked image attaches.
- `img-drop` dropping an image on the chat attaches it.
- `img-remove` `Remove <name>` drops an attachment before sending.
- `img-send` the sent message carries the image to the model and shows it in the bubble.

## How to get to it (user POV)

- In an open chat: paste (Cmd/Ctrl+V) into the message box, drag a file onto the chat, or press
  the image button left of the message box.

## Driving it with agent-browser

Preconditions:

- A chat is open with no run active.

- **Paste.** `agent-browser eval "$(cat .agents/skills/verify-pi-canopy/scripts/paste-image.js)"`.
  It prints `paste handled`, and `[aria-label="Attached images"] img` (alt `pasted.png`) appears.
- **Pick.** `agent-browser upload 'input[aria-label="Image files"]' <png path>`. A thumbnail
  appears under `Attached images`.
- **Send.** `agent-browser find label "Message text" fill "What is in this image?"`, then
  `agent-browser find role button click --name "Send"`. The user bubble shows the image
  (`Open image 1 from you full size`) and the reply reads `… Images received: 1. …`.
- **Proof.** Journey steps `paste-image`, `image-reaches-model`, screenshots `06-image-pasted`,
  `07-image-sent`.

## Gotchas

- agent-browser's `clipboard` command writes text only, so the paste step dispatches a `paste`
  ClipboardEvent carrying a PNG file at the focused box. That is the event a real paste fires;
  a keyboard Cmd+V with an OS clipboard image is not covered.
- A picked file does not prove paste, and the reverse; report each entry point separately.
- `Images received: 1` comes from the faux model counting image parts in the request, so it proves
  the image crossed the server into the model call.
