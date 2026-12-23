# shellcheck shell=bash
# shell: a real terminal beside a session (sessions-spec.md §5.8, SH-1 to SH-4) on the run's own tmux.
# Sourced by journey.sh; server_pid and restart_server are in restart.sh.

SHELL_PANE='document.querySelector("[data-shell-status]")'
# What the terminal shows. xterm pads its rows with no-break spaces.
SHELL_TEXT="($SHELL_PANE?.querySelector('.xterm-rows')?.innerText ?? '').replace(/\\u00a0/g, ' ')"
SHELL_PID_FILE="shell.pid"

shell_status() { js "$SHELL_PANE?.dataset.shellStatus ?? 'no terminal'" 2>/dev/null; }
shell_tail() { jsf "return $SHELL_TEXT.trim().slice(-300);" 2>/dev/null; }
# The last number the loop printed, 0 before the first.
last_tick() { jsf "return Number([...$SHELL_TEXT.matchAll(/tick-(\\d+)/g)].at(-1)?.[1] ?? 0);" 2>/dev/null; }

# shell_action NAME: pick NAME from the shell's own menu.
shell_action() {
  ab find role button click --name "Shell actions" >/dev/null &&
    wait_jsf "return all('[role=menuitem]').some((e) => txt(e) === $(json "$1"));" 5 &&
    ab find role menuitem click --name "$1" >/dev/null
}

journey_shell() {
  local pid="" before after
  ensure_paired
  ensure_project
  rm -f "$SCRATCH_REPO/$SHELL_PID_FILE"

  # 1. New shell here opens a pane beside the session. Nothing runs yet.
  if need add-project open; then
    if start_chat "Beside a shell" && wait_jsf 'return replies() >= 1;' 30 &&
      click_el 'return document.querySelector("h1 button");' &&
      wait_jsf 'return all("[role=menuitem]").some((e) => txt(e) === "New shell here");' 5 &&
      ab find role menuitem click --name "New shell here" >/dev/null &&
      wait_js "$SHELL_PANE?.dataset.shellStatus === 'not_started' && document.querySelectorAll('[data-pane]').length === 2" 15; then
      record open PASS "a second pane reads \"$(jsf 'return all("[role=status]").map(txt).find((t) => t.startsWith("Press any key")) ?? "";')\""
    else
      record open FAIL "terminal is '$(shell_status)' at $(js 'location.pathname' 2>/dev/null)"
    fi
    shot 02-not-started
  fi

  # 2. The first key starts it; a command prints into it.
  if need open run; then
    ab focus "[data-shell-status] textarea" >/dev/null
    ab press Space >/dev/null
    if wait_js "$SHELL_PANE?.dataset.shellStatus === 'attached'" 15; then
      sleep 1
      ab keyboard type "echo \$\$ > $SHELL_PID_FILE; n=0; while true; do n=\$((n+1)); echo tick-\$n; sleep 1; done" >/dev/null
      ab press Enter >/dev/null
    fi
    if wait_jsf "return /tick-3\\b/.test($SHELL_TEXT);" 20; then
      pid="$(cat "$SCRATCH_REPO/$SHELL_PID_FILE" 2>/dev/null)"
      record run PASS "the loop prints; its shell is pid $pid in the project folder"
    else
      record run FAIL "terminal is '$(shell_status)': $(shell_tail)"
    fi
    shot 03-running
  fi

  # 3. Canopy restarts. The command goes on, and the open page finds it again.
  if need run restart; then
    before="$(last_tick)"
    js 'window.__notReloaded = true' >/dev/null
    if ! restart_server USR2; then
      record restart FAIL "no new server; see $RUN/server.log"
    elif wait_jsf "return window.__notReloaded === true && $SHELL_PANE?.dataset.shellStatus === 'attached' && Number([...$SHELL_TEXT.matchAll(/tick-(\\d+)/g)].at(-1)?.[1] ?? 0) > $before + 3;" 45 &&
      kill -0 "$pid" 2>/dev/null; then
      after="$(last_tick)"
      record restart PASS "tick $before before, $after after, still pid $pid"
    else
      record restart FAIL "terminal is '$(shell_status)' after tick $before: $(shell_tail)"
    fi
    shot 04-restarted
  fi

  # 4. The list names the shell by its command, and a phone shows it full screen.
  if need run phone; then
    ab set viewport 390 844 >/dev/null
    if wait_jsf "return $SHELL_PANE?.offsetWidth > 300 && document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 1;" 15; then
      record phone PASS "the terminal is $(js "$SHELL_PANE.offsetWidth") px wide at 390 px and the page does not scroll"
    else
      record phone FAIL "width $(js "$SHELL_PANE?.offsetWidth"), page $(js 'document.documentElement.scrollWidth')x$(js 'document.documentElement.scrollHeight')"
    fi
    shot 05-phone
    ab set viewport 1280 900 >/dev/null
  fi

  # 5. Close shell asks first, because a command runs, and then ends it.
  if need run close; then
    if shell_action "Close shell" &&
      wait_jsf 'return txt(document.querySelector("[role=alertdialog]")).includes("This stops");' 5; then
      shot 06-close
      click_el 'return all("[role=alertdialog] button").find((b) => txt(b) === "Close shell");' || true
    fi
    if wait_js "!$SHELL_PANE && document.querySelectorAll('[data-pane]').length === 1" 15 &&
      ! kill -0 "$pid" 2>/dev/null; then
      record close PASS "asked first; the pane closed and pid $pid ended"
    else
      record close FAIL "terminal is '$(shell_status)', pid $pid $(kill -0 "$pid" 2>/dev/null && echo runs || echo ended)"
    fi
    shot 07-closed
  fi
}
