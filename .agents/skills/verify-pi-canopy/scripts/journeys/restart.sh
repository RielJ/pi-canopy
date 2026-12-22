# shellcheck shell=bash
# restart: runs and approvals that outlive the server (option1-rewrite.md; findings F156, F165, F166).
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# `just start-faux` runs the server under scripts/relaunch.sh, which starts it again after SIGUSR2
# (exit 75, as POST /api/server/restart does) and after a crash. The pi hosts keep running meanwhile.
# The prompts are in packages/host/src/features/testing/scripted-extension.ts.

SLOW_PROMPT="answer over a restart"
OUTSIDE_PROMPT="write outside the folder"
OUTSIDE_FILE="restart-outside.txt"

server_pid() { lsof -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -1; }

# restart_server SIGNAL: signal the server; true once another process answers on its port.
restart_server() {
  local before now deadline=$((SECONDS + 40))
  before="$(server_pid)"
  [[ -n "$before" ]] || return 1
  # Only a server this run started: its process group is the run's.
  [[ "$(ps -o pgid= -p "$before" | tr -d ' ')" == "$PGID" ]] || return 1
  kill "-$1" "$before" || return 1
  while ((SECONDS < deadline)); do
    now="$(server_pid)"
    if [[ -n "$now" && "$now" != "$before" ]] && curl -fsS "$ORIGIN/healthz" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  return 1
}

# run_outlives STEP SIGNAL: a new chat's turn is half done when the server stops. The open page,
# without a reload, shows the rest of the same turn.
run_outlives() {
  local step="$1" signal="$2" before
  # Transcript rows only: the Outline sits in the same Conversation section and repeats texts.
  local rows='all("[data-row-key]").map(txt).join(" ").replace(/\s+/g, " ")'
  if ! start_chat "$SLOW_PROMPT" || ! wait_jsf 'return flat().includes("Part one is here.");' 20; then
    record "$step" FAIL "the turn never began: $(jsf 'return flat().slice(-200);' 2>/dev/null)"
    return
  fi
  js 'window.__notReloaded = true' >/dev/null
  before="$(server_pid)"
  if ! restart_server "$signal"; then
    record "$step" FAIL "no new server after SIG$signal to $before; see $RUN/server.log"
    return
  fi
  if [[ "$(jsf 'return flat().includes("Part two is here.");')" == true ]]; then
    record "$step" FAIL "the turn ended before the new server was up; the step proves nothing"
    return
  fi
  if wait_jsf "const rows = $rows; return window.__notReloaded === true && ['one', 'two'].every((n) => rows.split('Part ' + n + ' is here.').length === 2);" 45; then
    record "$step" PASS "SIG$signal: server $before is now $(server_pid); the open page shows the whole answer once"
  else
    record "$step" FAIL "after SIG$signal (reloaded: $(js 'window.__notReloaded !== true')): $(jsf 'return flat().slice(-300);' 2>/dev/null)"
  fi
}

journey_restart() {
  ensure_paired
  ensure_project

  local asked="" stepper='document.querySelector("[data-role=card-stepper]")'

  # 1. A write outside the project folder waits for the user.
  if need add-project approval; then
    if start_chat "$OUTSIDE_PROMPT" &&
      wait_jsf "return txt($stepper).includes('$OUTSIDE_FILE');" 30; then
      asked="$(js 'location.pathname')"
      record approval PASS "stepper: $(jsf "return txt($stepper).replace(/\\s+/g, ' ').slice(0, 160);")"
    else
      record approval FAIL "no approval stepper: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 02-approval
  fi

  # 2. and 3. A running turn outlives a restart, and a crash.
  if need add-project run-restart; then
    run_outlives run-restart USR2
    shot 03-run-restart
  fi
  if need run-restart run-crash; then
    run_outlives run-crash KILL
    shot 04-run-crash
  fi

  # 4. The approval from step 1 still waits, and approving it runs the call.
  if need approval approval-kept; then
    if ! need run-crash approval-kept; then return; fi
    ab open "$ORIGIN$asked" >/dev/null
    if ! wait_jsf "return txt($stepper).includes('$OUTSIDE_FILE');" 20; then
      record approval-kept FAIL "the card is gone: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    elif [[ -e "$SCRATCH_HOME/$OUTSIDE_FILE" ]]; then
      record approval-kept FAIL "$OUTSIDE_FILE was written before the approval"
    else
      click_el "return all('button', $stepper).find((b) => txt(b) === 'Approve');" || true
      if wait_jsf "return !$stepper && flat().includes('Wrote it outside.');" 30 &&
        [[ -e "$SCRATCH_HOME/$OUTSIDE_FILE" ]]; then
        record approval-kept PASS "approved after a restart and a crash; the call then wrote $OUTSIDE_FILE"
      else
        record approval-kept FAIL "after Approve: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
      fi
    fi
    shot 05-approval-kept
  fi
}
