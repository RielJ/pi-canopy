# Pairing

The server prints one pairing link at startup, `http://127.0.0.1:<port>/pair#ott=<token>`.
Opening it on the server's origin signs the device in and lands on the chat list. Each link works
once and expires after 5 minutes; a used, expired, or garbage link shows an alert saying so.

## Sub-features

- `pair-ok` the printed link signs in and lands on `/chats`.
- `pair-session` the session cookie works for `/api` from the page.
- `pair-used` the same link a second time shows the rejection alert.
- `pair-garbage` a made-up token shows the same alert.
- `pair-gate` any app page without a session shows "Pair this device".

## How to get to it (user POV)

- Copy the `pairUrl` from the server's terminal (`"msg":"pair a device"` log line) and open it.
- Open any app page (for example `/chats`) without a session.

## Driving it with agent-browser

Preconditions:

- Doctor ok; the browser session has no cookie for this origin (a new `AGENT_BROWSER_SESSION`).

- **Pair.** Run `scripts/driver.sh pair "$RUN"`. The URL becomes `$ORIGIN/chats` and the
  heading `Chats` shows.
- **Session works.** Run `agent-browser eval 'fetch("/api/threads").then(r => r.status)'`. It
  prints `200`.
- **Used link.** In a second session (`AGENT_BROWSER_SESSION="$BROWSER_SESSION-used"`), open the
  same `pairUrl`. An alert titled `This pair link didn't work` reads `This pair link was already
  used, has expired, or is not a pi-canopy link. …`.
- **Garbage link.** Open `$ORIGIN/pair#ott=garbage-token`. The same alert shows.
- **Gate.** In a fresh session open `$ORIGIN/chats`. The `Pair this device` screen shows. (Not
  in `journey.sh` and not yet run by this skill; report it as unverified until a run covers it.)
- **Proof.** `driver.sh shot "$RUN" 01-paired` and `09-used-pair-link` (journey steps `pair`,
  `used-pair-link`).

## Gotchas

- The token is in the URL fragment, so the server never logs a page request with it; the page
  posts it to `/api/auth/one-time-token/verify`.
- better-auth answers a used and a garbage token alike: 400 `{"message":"Invalid token"}`. The
  alert cannot tell them apart, by design.
- Only one link is printed per server start. To pair a second browser, restart the instance
  (cleanup and launch again).
- Close the extra `-used` session (`agent-browser close`) or cleanup will not see it.
