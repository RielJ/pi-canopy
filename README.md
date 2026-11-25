# pi-canopy

A web app for running Pi coding agents on your own machine. The spec is
`.plans/pi-canopy-spec.md`; run `just` to list the tasks.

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
`pnpm install --frozen-lockfile`, the web build and the typecheck there, writes a `RELEASE` file,
and points `~/.local/share/pi-canopy/current` at the new release. If any step fails, it deletes the
half-built release and leaves `current` unchanged. It keeps the 3 newest releases, plus the current
one and any release a running process uses.

### Run it

```sh
just canopy
```

`just canopy` runs the `current` release on `127.0.0.1:7420` against `~/.local/share/pi-canopy`
with `NODE_ENV=production`. It refuses to start until a release exists. At startup it prints the
release and a pairing link: open the link to pair your browser. Only one server can use a data dir
at a time; a second one exits with `another pi-canopy server (pid N, port P) is using <dir>`.

### Update

Run `just release` again while `just canopy` is running. After the swap, the release script sends
the server `SIGUSR2`:

1. The server waits for running tool calls to finish, so no `bash`, `write` or `edit` is cut off
   halfway. It waits at most `PI_CANOPY_RESTART_WAIT_MS` (default 10 minutes) and logs
   `restart pending: N tool calls running` once a minute.
2. It shuts down. Runs that were streaming a model reply pause.
3. `just canopy` starts the server again from the new `current`. Pi Durable resumes the paused
   runs.
4. Reload the browser tab.

### Roll back

```sh
just release <older-sha>
```

A rollback is a new release of an older commit, and it updates the same way.

### Dev and test servers

`just server`, `just dev`, `just web` and `just start` run the working tree against
`<repo>/.pi/dev-data` on port 7421, so they never share the release's data or port. Set
`PI_CANOPY_DATA_DIR` or `PI_CANOPY_PORT` to override. The dev data dir starts empty: pair the
browser again and add your projects once. Both servers read the same `~/.config/pi-canopy`
(`config.json`, project settings, the auth secret).
