# Messaging

The composer at the bottom of a chat sends a message; the assistant's reply streams into the
transcript over the sync socket, then shows a usage footer (model, tokens).

## Sub-features

- `msg-send` `Send` posts the text; the user bubble appears.
- `msg-stream` the reply grows in place while it streams.
- `msg-usage` a finished reply shows `Usage` with model `s1`.
- `msg-queue` while a run is active the box reads `Queue a follow-up…` and `Stop the run (Esc)` shows.

## How to get to it (user POV)

- Open a chat (chats.md), type in `Message text`, press `Send` (or Enter).

## Driving it with agent-browser

Preconditions:

- A chat is open with no run active (`Send` enabled once text is typed).

- **Type.** `agent-browser find label "Message text" fill "answer in two parts"`. `Send`
  becomes enabled.
- **Send.** `agent-browser find role button click --name "Send"`. A user bubble with the text shows.
- **Stream.** `Part one is here.` shows about 3 s before `Part two is here.`.
- **Done.** Both parts show and a `Usage` list shows `s1`.
- **Proof.** Journey step `send-stream`, screenshots `04-streaming` and `04-streamed`.

## Gotchas

- Part one is alone for about 3 s. Poll from right after the click or that state is missed.
- With a real provider (`just start` and real credentials in the scratch HOME) the reply text is
  not fixed; assert growth and the usage footer, not the words.
- A send right after another is queued, not rejected: wait for the reply before the next step.
