# pi-canopy

> [!WARNING]
> pi-canopy agents run real tools on this machine. They run shell commands and edit files with your
> user's permissions, and anyone with a paired device can make them run commands. Keep `bind` on
> `127.0.0.1` unless another device needs to connect. Never expose the port to the internet. If you
> lose a paired device, [revoke it](#revoke-a-device) at once.

pi-canopy is a web app for running many Pi coding agents on
your own machine, and for keeping track of what they are doing.

A long design or build effort with an agent rarely fits in one chat. A topic splits into
sub-questions, some of them depend on others, some turn into code, and after a day you no longer
know what is open, what is blocked, and what is waiting for you. pi-canopy treats that work as a
tree. A **root** is one topic bound to a git repo. Any conversation can **fork** into branches, a
branch can wait on its siblings, and the **graph** shows every branch with its status. When all
branches of a fork finish, their summaries flow back into the parent conversation.

Agents work in two modes:

- **Discuss** answers, reads code, and proposes plans. It runs at once, without the build queue.
  When it edits, the edits go to a separate edit worktree, never your checkout.
- **Build** writes code in its own git worktree, on its own branch, and commits there. Builds wait
  in a queue (6 at a time by default). pi-canopy never pushes, and a feature reaches your
  base branch only when you click **Graft into** that branch (for example, **Graft into main**).

Everything runs on your machine: one local server, and the `pi` processes it starts for the agents.
Each conversation is a pi session file, so it survives a crash or a restart, and every open browser
tab sees the same live state. Agents use the credentials and default model of your existing `pi` CLI
login.

pi-canopy is a personal, single-user project. Its design is modelled on teej_dv's Ship studio.

Read the [docs](https://canopy.rielj.xyz), or try the [live demo](https://canopy.rielj.xyz/demo/):
the web app with sample data and a mock API. No agents run there.

## What you can do

The app has four pages, and each one answers a different question.

| Page          | What it shows                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Your turn** | What needs you now: sessions that ask you a question, failed runs, plans to review, and branches ready to start.                                     |
| **Terminals** | Every open session, with its tree of agents. A session can build here, split the work into agents, or start separate sessions for separate features. |
| **Tree**      | Each root as a tree of threads, with statuses, dependencies, and the forks between them. Click a node to open its chat.                              |
| **Tasks**     | The project's tasks: bugs and questions that you or an agent filed, with their blockers. Start a session on a task with one click.                   |

Inside a chat you can:

- switch the model for the next message, and switch between Discuss and Build,
- attach images, invoke your pi skills with `/skill:<name>`, and answer the agent's questions with
  buttons and notes,
- review a plan the agent proposes, edit it, and launch its branches,
- open the files the agent mentions, and jump through a long reply with the outline.

pi-canopy also loads your pi extensions and skills from `~/.pi/agent`. Switch each extension on or
off globally or per project in **Settings**.

## Get started

You need:

- [Bun](https://bun.sh) 1.5,
- [`just`](https://github.com/casey/just) and git,
- a logged-in `pi` CLI (`pi auth login <provider>`, for example `pi auth login anthropic`).
  pi-canopy reads `~/.pi/agent/auth.json` and `~/.pi/agent/settings.json`. Without a login, the
  server warns at startup and each reply fails with the login command to run. A login takes effect
  without a restart.

To run pi-canopy from the working tree:

1. Install the dependencies.

   ```sh
   just install
   ```

   The server looks for the shared `pi-check` binary in `PI_CHECK_BIN`, `~/.pi/agent/bin/pi-check`,
   `~/.local/bin/pi-check`, and `PATH`, in that order. Set `PI_CHECK_BIN=off` to disable discovery.

2. Start the server and the web dev server.

   ```sh
   just dev
   ```

3. Open the pairing link that the server prints at startup. The link pairs your browser and expires
   after one use.
4. Open `http://127.0.0.1:7422`, add a project (any git repo on this machine), and start a chat.

To try the UI without a server, run `just mock`. It serves the web app against mock data.

The server listens on `127.0.0.1` by default. To use it from another device, follow
[Use pi-canopy from your phone](#use-pi-canopy-from-your-phone).

## Use pi-canopy from your phone

These steps connect a phone, or any other device, to the release server that `just canopy` runs
on port 7420. Tailscale is the recommended path. The server stays on loopback, and the phone
reaches it over HTTPS inside your tailnet. A plain LAN connection also works, but it sends
everything unencrypted.

### Connect through Tailscale

You need Tailscale on this machine and on the phone, signed in to the same tailnet.

1. Keep `bind` on loopback. Leave it out of `~/.config/pi-canopy/config.json`, or set it to
   `127.0.0.1`.
2. Proxy your machine's tailnet name to the server port.

   ```sh
   tailscale serve --bg http://127.0.0.1:7420
   ```

   Tailscale Serve now answers at `https://<machine>.<tailnet>.ts.net` and forwards each request to
   port 7420. With `--bg`, it keeps running after you close the terminal and after a reboot. If
   HTTPS certificates are off in your tailnet, the command prints a link to turn them on.
   `tailscale serve status` shows the URL. The syntax comes from Tailscale's
   [`tailscale serve` command reference](https://tailscale.com/docs/reference/tailscale-cli/serve).

3. Set `publicUrl` in `~/.config/pi-canopy/config.json` to that URL, and keep the file's other
   keys.

   ```json
   {
     "publicUrl": "https://<machine>.<tailnet>.ts.net"
   }
   ```

4. Restart `just canopy`. The server logs
   `publicUrl is set: open the app at https://<machine>.<tailnet>.ts.net, not http://127.0.0.1:7420`.
5. From the repo, print a pairing link.

   ```sh
   bun canopy pair
   ```

   In a terminal, the command prints the link, its expiry time, and a QR code:

   ```text
   Pair a device: open this link, or scan the QR code with the phone's camera.
   https://<machine>.<tailnet>.ts.net/pair#ott=<token>
   Single use; expires 2026-05-04T09:12:00.000Z.
   ```

   Or open the app menu → Pair a device, in a browser already signed in at `publicUrl`. The
   dialog shows a new link as a QR code, with a Copy button and the time it has left.

6. Scan the QR code with the phone's camera and open the link. The link works once and expires
   after 5 minutes, so run `bun canopy pair` again for each device.

On this machine, open the app at `publicUrl` and pair it with a new link, or keep using
`http://127.0.0.1:7420` [with a PIN](#sign-in-with-a-pin-on-this-machine).

`bun canopy pair` mints links for the server that uses `~/.local/share/pi-canopy`, the release's
data dir. Set `PI_CANOPY_DATA_DIR` to pick another one. The command works whether the server is
running or stopped. When you pipe it, it prints only the URL, so `bun canopy pair | pbcopy`
copies the link.

### Sign in with a PIN on this machine

Pairing links point at `publicUrl` when it is set. To use `http://127.0.0.1:7420` on the machine
that runs the server, set a PIN:

```sh
bun canopy pin
```

The command asks for at least 6 digits, twice, and works whether the server is running or stopped.
Then open `http://127.0.0.1:7420` and type the PIN. The browser stays signed in until you do not
open the app in it for 30 days, or you revoke its session.

- The PIN works only on this machine. The server refuses it through `publicUrl` and from every other
  device.
- After 5 wrong tries the server makes you wait 30 seconds. Each further wrong try doubles the wait,
  up to 15 minutes. A pairing link still works in the meantime.
- `just dev` keeps its own data, so it has its own PIN: set it with `just dev-canopy pin`.
- If you forget the PIN, run `bun canopy pin` again. A new PIN also ends the wait.
- `bun canopy pin off` removes the PIN. Neither command signs out a browser: to do that,
  [revoke its session](#revoke-a-device).

### Sign in with Tailscale instead of a pairing link

With `tailscaleSignIn` on, a device that opens `publicUrl` through `tailscale serve` signs in
without a pairing link. The server asks Tailscale which device and login made the request
(`tailscale whois`), and signs the device in only when the login is allowed and the device is not
tagged. By default the allowed login is the one this machine is signed in to Tailscale with, so
your own phone and laptop sign in and devices shared with you from other accounts do not.

1. Set `tailscaleSignIn` next to `publicUrl` in `~/.config/pi-canopy/config.json`:

   ```json
   {
     "publicUrl": "https://<machine>.<tailnet>.ts.net",
     "tailscaleSignIn": true
   }
   ```

   To allow other logins, list them instead: `"tailscaleSignIn": { "logins": ["you@example.com"] }`.

2. Restart `just canopy`. The server logs `tailscale sign-in is on` with the number of allowed logins.
3. Open `publicUrl` on the phone. The app opens without the pair screen. **Settings** → **Devices**
   shows the session under the device's Tailscale name.

Requests to `http://127.0.0.1:7420` never sign in this way, because they did not come through
Serve. To sign out a device, revoke its session in **Settings**. The device then gets the pair
screen, and it can sign in again only with a pairing link. A session that expires does not block
the device.

Know these limits before you turn it on:

- Any program on this Mac can open `publicUrl` and be signed in as you, including programs run by
  other accounts on the Mac. This is how Tailscale Serve works: it sends your login with every
  request it proxies. Turn the setting off on a Mac you share with people you do not trust.
- `bind` must stay `127.0.0.1` (or `localhost`, `::1`). The server refuses to start otherwise,
  because a device that could reach the server directly could forge the headers Serve adds.

### Connect over plain HTTP

Use this path only when Tailscale Serve is not an option. The session cookie is not `Secure`, and
the traffic is plain HTTP. On a LAN, anyone on the network can read it, the session cookie
included. A tailnet IP is safer than a LAN IP, because Tailscale encrypts traffic between devices.

1. Remove `publicUrl` from `~/.config/pi-canopy/config.json`. When it is set, pairing links point
   at it.
2. Set `bind` to an address of this machine that the phone can reach: a LAN IP, or the tailnet IP
   that `tailscale ip -4` prints.

   ```json
   {
     "bind": "192.168.1.20"
   }
   ```

3. Restart `just canopy`. The server now listens only on that address, so open the app at
   `http://192.168.1.20:7420` on this machine too.
4. Run `bun canopy pair`, and scan the QR code with the phone. The link points at
   `http://192.168.1.20:7420`.

To reach the server by a name instead of the IP, such as the machine's MagicDNS name, add the name
to `allowedHosts`.

### Revoke a device

To sign out one device, open **Settings** and revoke its session in the **Devices** section.

To sign out every device from the terminal, run:

```sh
bun canopy sessions revoke --all
```

It prints `Revoked 3 device sessions. Every device must pair again.` and works whether the server
is running or stopped. A revoked device gets a 401 on its next request, and its live connection
closes at the next heartbeat. Unused pairing links stop working too. The command also signs out
the browser on this machine, so pair it again with `bun canopy pair` or type your PIN. The PIN
itself keeps working: to change it, run `bun canopy pin`.

To stop proxying, run `tailscale serve reset`. It removes every Tailscale Serve setting on this
machine.

## Network settings in config.json

`~/.config/pi-canopy/config.json` holds the network keys below. The server reads them at startup,
so restart it after a change. `bun canopy pair` and `bun canopy sessions revoke --all` read them
too. If a value is invalid, the server refuses to start and names the key.

| Key               | Default       | What it does                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bind`            | `"127.0.0.1"` | The address the server listens on. It is always an allowed host.                                                                                                                                                                                                                                             |
| `port`            | `7420`        | The port the server listens on. `PI_CANOPY_PORT` overrides it.                                                                                                                                                                                                                                               |
| `publicUrl`       | unset         | The origin that `tailscale serve` or another reverse proxy exposes the server at, such as `https://box.tailnet.ts.net`. It must be an `http` or `https` origin with no path. Pairing links use it, its hostname is an allowed host, and its origin is trusted. With `https`, the session cookie is `Secure`. |
| `allowedHosts`    | `[]`          | Extra `Host` header names the server answers to, such as a MagicDNS name. `127.0.0.1`, `localhost`, and `bind` are always allowed.                                                                                                                                                                           |
| `tailscaleSignIn` | `false`       | `true` signs in devices of this machine's Tailscale login that open `publicUrl` through `tailscale serve`; `{ "logins": [...] }` names the allowed logins. Needs `publicUrl` and a loopback `bind`. See [Sign in with Tailscale](#sign-in-with-tailscale-instead-of-a-pairing-link).                         |
| `trustedOrigins`  | `[]`          | Extra origins that may sign in and open the sync socket, for example the Vite dev server `http://127.0.0.1:7422`. The server always trusts `http://<host>:<port>` for every allowed host.                                                                                                                    |

The app writes the `settings` key of the same file from **Settings**.

## Using pi-canopy on this repo

Run a release of pi-canopy for daily work on pi-canopy itself, and keep building it in the working
tree. The release is a separate copy of a commit, so edits, branch switches and dev servers never
change the server you work in.

### Build a release

```sh
just release          # builds main
just release <ref>    # builds any commit, branch or tag
```

`just release` exports the committed tree with `git archive` (uncommitted files never ship) into
`~/.local/share/pi-canopy/releases/<shortsha>-<YYYYMMDDHHMM>`. It then runs
`bun install --frozen-lockfile`, the web build and the typecheck there, starts the new server once
on an empty data dir to check that it can start, writes a `RELEASE` file, and points `~/.local/share/pi-canopy/current` at the new release. If any step fails, it deletes the
half-built release and leaves `current` unchanged. It keeps the 3 newest releases, plus the current
one and any release a running process uses.

### Run it

```sh
just canopy
```

`just canopy` runs the `current` release on port 7420 against `~/.local/share/pi-canopy` with
`NODE_ENV=production`. It listens on `127.0.0.1` unless you set `bind`. It refuses to start until a
release exists. At startup it prints the release and a pairing link: open the link to pair your
browser. Only one server can use a data dir
at a time; a second one exits with `another pi-canopy server (pid N, port P) is using <dir>`.

### Update

Refresh the page. While `just canopy` runs, it builds `main` in the background once `main` has had
no new commit for a minute. The next page load restarts the server onto the finished build, shows
"Updating pi-canopy…" until it answers, and then loads the page. Until you load a page, nothing
changes. Files you have not committed are never included. If a build fails, the server stays on the
release it has, and **⋯ → Update** shows the error.

Running agents continue through the restart, because they run in their own processes.

To update without waiting for the background build, use **⋯ → Update** or run `just release`. Both
build `main` and restart the server when the build is done.

### Roll back

```sh
just release <older-sha>
```

A rollback is a new release of an older commit, and it updates the same way. `just release` refuses
a commit from before the switch to `packages/core`: that server cannot read the current data.
Background builds stop after a rollback, so a refresh does not undo it. Run `just release` to follow
`main` again.

### Dev and test servers

`just server`, `just dev`, `just web` and `just start` run the working tree against
`<repo>/.pi/dev-data` on port 7421, so they never share the release's data or port. The Vite page is
on port 7422. You can run `just dev` and `just canopy` at the same time and stay signed in to both:
the dev server has its own session cookie. Set
`PI_CANOPY_DATA_DIR` or `PI_CANOPY_PORT` to override. The dev data dir starts empty: pair the
browser again and add your projects once. Both servers read the same `~/.config/pi-canopy`
(`config.json`, project settings, the auth secret). A `publicUrl` applies to the dev server too, so
its pairing links point at the release behind `tailscale serve`. To pair a dev server, remove
`publicUrl` and restart the dev server.

## Develop

The repo is a Bun workspace. Its main packages:

| Package           | Contents                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `packages/core`   | The Hono server: trees, projects, tasks, extensions, the terminal, and the sync socket.      |
| `packages/host`   | The pi host processes that run the agent sessions.                                           |
| `packages/web`    | The React app: TanStack Router, React Flow with ELK for the graph, streamdown for chat text. |
| `packages/shared` | Zod schemas for the API and documents, shared by both.                                       |

Code is grouped by feature in `packages/<pkg>/src/features/<name>/`, with tests in a `__tests__/`
folder beside the files they test. `AGENTS.md` has the layout rules and the commit rules.

Common tasks:

| Command              | What it does                                                                         |
| -------------------- | ------------------------------------------------------------------------------------ |
| `just`               | Lists every recipe.                                                                  |
| `just check`         | Typecheck, lint, format check, and the folder rules. No tests.                       |
| `just test [path]`   | Runs all tests, or the tests under one path.                                         |
| `just test-affected` | Tests for what changed; the full suite after a lockfile or config change. Per slice. |
| `just ci`            | `just check`, then all tests. Each merge batch passes it.                            |
| `just bench`         | The timing budgets, one file at a time, on an otherwise idle machine.                |

## Specs

- `.pi/plans/pi-canopy-spec.md`: the main spec, with the workflows, the data model, and the API.
- `.pi/plans/tracker-tasks-spec.md`: tasks and the Tracker.
- `.pi/plans/loop-factory-spec.md`: feature roots.
- `.pi/plans/libraries.md`: the libraries picked for each area, and why.
