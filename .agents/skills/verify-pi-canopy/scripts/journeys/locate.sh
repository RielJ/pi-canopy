# shellcheck shell=bash
# locate: a project whose folder moved on disk is pointed at its new place from Home, and an old
# session answers there. Sourced by journey.sh, which defines record, need, shot, js and the rest.

journey_locate() {
  local old new chat
  ensure_paired
  ensure_project
  old="$SCRATCH_REPO"
  new="$old-moved"

  if need add-project missing; then
    if ! new_chat "before the move"; then
      record missing FAIL "the session never answered"
      return
    fi
    chat="$(js 'location.pathname')"
    # The test's own temp repo, in the throwaway HOME.
    mv "$old" "$new"
    ab open "$ORIGIN/" >/dev/null
    if wait_jsf 'return all("[role=option]").some((o) => txt(o).includes("Folder not found"));' 20; then
      record missing PASS "Home says the folder was not found"
    else
      record missing FAIL "rows: $(jsf 'return all("[role=option]").map(txt).join(" | ").slice(0, 300);' 2>/dev/null)"
    fi
    click_el 'return all("[role=option]").find((o) => txt(o).includes("Folder not found"));' || true
    wait_jsf 'return all("button").some((b) => txt(b) === "Locate");' 10 || true
    shot 01-missing
  fi

  if need missing locate; then
    click_el 'return all("button").find((b) => txt(b) === "Locate");' || true
    wait_js '!!document.querySelector("[role=dialog] input[role=combobox]")' 10 || true
    shot 02-dialog
    ab fill "[role=dialog] input[role=combobox]" "$new" >/dev/null
    wait_jsf 'return all("[role=dialog] button").some((b) => txt(b) === "Use this folder" && !b.disabled);' 10 || true
    click_el 'return all("[role=dialog] button").find((b) => txt(b) === "Use this folder");' || true
    SCRATCH_REPO="$new"
    if wait_jsf 'return !document.querySelector("[role=dialog]") && !document.body.innerText.includes("Folder not found");' 20 &&
      [[ "$(project_id 2>/dev/null)" == "$PROJECT_ID" ]]; then
      # Later journeys on this run use the repo where it is now.
      echo "SCRATCH_REPO='$new'" >>"$RUN/state.env"
      record locate PASS "project $PROJECT_ID is now at $new"
    else
      record locate FAIL "dialog: $(jsf 'return txt(document.querySelector("[role=dialog]") ?? document.body).slice(0, 300);' 2>/dev/null)"
    fi
    shot 03-located
  fi

  if need locate old-session; then
    ab open "$ORIGIN$chat" >/dev/null
    # The old reply must be on the page before sending: send_wait counts replies, and history that
    # renders late would count as the new answer.
    if wait_jsf 'return conversation().includes("before the move") && replies() === 1;' 20 &&
      send_wait "after the move" &&
      wait_jsf 'return replies() === 2 && !flat().includes("Waking…");' 30 && [[ ! -e "$old" ]]; then
      record old-session PASS "the old session kept its history and answered; nothing came back at $old"
    else
      record old-session FAIL "old folder exists: $([[ -e "$old" ]] && echo yes || echo no); replies: $(jsf 'return replies();' 2>/dev/null); page: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 04-old-session
  fi
}
