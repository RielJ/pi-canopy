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
- `pair-dialog` ⋯ → Pair a device mints a new link and shows it as a QR code (journey
  `pair-dialog`).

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

## Pair a device dialog

A signed-in browser mints a link itself: ⋯ menu → Pair a device, or Settings → Global → Devices →
Pair a device. Each open calls `POST /api/pair-links` and shows the new link as a QR code, in a
read-only field with Copy, and with an "Expires in m:ss" countdown. At expiry the QR fades and
New link mints again. When the server's origin is loopback (`reachable: false`), a warning
"Your phone can't reach this server yet." with the `tailscale serve` step replaces the QR; the
link and Copy stay. Closing the dialog refetches the Devices list.

Run it with `scripts/journey.sh pair-dialog` (or through
`request_test({"test": ".agents/skills/verify-pi-canopy/scripts/journey.sh pair-dialog"})`).
Steps:

- `open-dialog` ⋯ → Pair a device opens the dialog, and its field holds `$ORIGIN/pair#ott=…`.
- `loopback-warning` the faux instance listens on `127.0.0.1`, so the dialog shows the warning
  with `tailscale serve --bg $ORIGIN` (the server's own origin, `localOrigin` in the mint
  response), no QR, and keeps the link with Copy.
- `qr-visible` the QR `svg[role=img][aria-label="QR code for the pairing link"]` is at least
  150px square, with "Expires in m:ss" and "Works once. Scan with the phone's camera." A loopback
  server never answers `reachable: true`, so this step wraps `window.fetch` in the page and flips
  only that flag on `/api/pair-links` responses. The link is still the server's.
- `fresh-link` the second open shows a different link than the first.
- `link-pairs` the dialog's link, opened in a new browser session
  (`$BROWSER_SESSION-pair-dialog`), lands on the chat list with `GET /api/threads` 200.
- `phone-fit` at a 375x812 viewport the dialog is a bottom sheet inside the viewport, with no
  sideways scroll.
- **Proof.** `pair-dialog/01-open-dialog.png`, `02-qr-visible.png`, `03-phone-fit.png`.

The journey never prints a minted link: it is a credential until used or expired.

## Gotchas

- The token is in the URL fragment, so the server never logs a page request with it; the page
  posts it to `/api/auth/one-time-token/verify`.
- better-auth answers a used and a garbage token alike: 400 `{"message":"Invalid token"}`. The
  alert cannot tell them apart, by design.
- Only one link is printed per server start. To pair a second browser, restart the instance
  (cleanup and launch again).
- Close the extra `-used` session (`agent-browser close`) or cleanup will not see it.
