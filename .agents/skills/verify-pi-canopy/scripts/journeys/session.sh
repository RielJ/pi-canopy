# shellcheck shell=bash
# session: the slash commands of a main session (sessions-spec.md, step 2a) on a real pi host.
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# The scripted extension registers `/greet`: it asks CONFIRM_TITLE, and Yes sends "say hello".

DRAFT='document.querySelector("textarea[aria-label=\"Message text\"]")?.value'

# type_slash TEXT: type TEXT with real keys, so the list opens as it does for a user.
type_slash() {
  # `fill ""` leaves the old draft in place, so select it and press Backspace. Not with Meta+a: on
  # macOS that key opens the About This Mac window on the user's screen, and selects nothing.
  ab find label "Message text" click >/dev/null &&
    ab eval 'document.querySelector("textarea[aria-label=\"Message text\"]").select()' >/dev/null &&
    ab press Backspace >/dev/null && wait_js "$DRAFT === ''" 5 && ab keyboard type "$1" >/dev/null
}

journey_session() {
  local stepper='document.querySelector("[data-role=card-stepper]")'
  ensure_paired
  ensure_project

  # 1. `/` lists the extension's command, then the two canopy runs itself.
  if need add-project commands; then
    if new_chat "hello" && type_slash "/" &&
      wait_jsf 'const names = all("[role=listbox][aria-label=Commands] [role=option]").map(txt); return ["greet", "model", "compact"].every((n) => names.some((t) => t.includes(n)));' 20; then
      record commands PASS "/ lists greet, model and compact"
    else
      record commands FAIL "list: $(jsf 'return all("[role=option]").map(txt).join(" | ").slice(0, 300);' 2>/dev/null)"
    fi
    shot 01-commands
  fi

  # 2. The command's dialog is a card, and Yes lets the command go on.
  if need commands command-dialog; then
    type_slash "/greet" && ab press Enter >/dev/null
    # The pick leaves "/greet " in the draft; Send runs it.
    click_el 'return document.querySelector("button[aria-label=Send]:not(:disabled)");' || true
    if wait_jsf "return txt($stepper).includes('Delete the scratch file?');" 20; then
      shot 02-command-dialog
      click_el "return all('button', $stepper).find((b) => txt(b) === 'Yes');" || true
      if wait_jsf "return !$stepper && flat().includes('Hello from the script.');" 30; then
        record command-dialog PASS "/greet asked on a card; Yes let it send its message, which was answered"
      else
        record command-dialog FAIL "after Yes: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
      fi
    else
      record command-dialog FAIL "no card: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 03-command-done
  fi

  # 3. /compact runs at once, without a message. This session is too small, so pi refuses, and the
  # toast gives pi's reason. A compaction that works is in the harness contract suite.
  if need commands compact; then
    type_slash "/compact" && ab press Enter >/dev/null
    if wait_jsf 'return document.body.innerText.includes("Nothing to compact");' 20; then
      record compact PASS "pi refused a session this small, and the toast says why"
    else
      record compact FAIL "toasts: $(jsf 'return all("[data-sonner-toast]").map(txt).join(" | ");' 2>/dev/null)"
    fi
    shot 04-compact
  fi

  # 4. /model opens the model picker.
  if need commands model; then
    type_slash "/model" && ab press Enter >/dev/null
    if wait_jsf 'return all("[role=menuitemradio]").length > 0;' 10; then
      record model PASS "/model opened the picker"
    else
      record model FAIL "no model menu"
    fi
    shot 05-model
    ab press Escape >/dev/null 2>&1 || true
  fi

  # 5. ⋯ → Move to its own worktree: the session goes on there, with its conversation.
  if need commands move-to-worktree; then
    local before after
    before="$(git -C "$SCRATCH_REPO" worktree list | wc -l | tr -d ' ')"
    ab reload >/dev/null
    wait_js '!!document.querySelector("button[aria-label=\"Thread actions\"]")' 15 || true
    menu_item "Move to its own worktree" || true
    wait_js '!!document.querySelector("[role=alertdialog]")' 10 || true
    shot 06-move-dialog
    click_el 'return all("[role=alertdialog] button").find((b) => txt(b) === "Move session");' || true
    wait_js '!document.querySelector("[role=alertdialog]")' 30 || true
    after="$(git -C "$SCRATCH_REPO" worktree list | wc -l | tr -d ' ')"
    # A session that builds sends with Build. Told of its worktree, the scripted model writes b.txt.
    ab find label "Message text" fill "say hello" >/dev/null &&
      ab find role button click --name "Build" --exact >/dev/null || true
    if [[ "$after" == $((before + 1)) ]] &&
      wait_jsf 'return flat().includes("You are now in your own worktree") && flat().includes("Wrote b.txt") && replies("Hello from the script.") >= 1;' 30 &&
      [[ ! -e "$SCRATCH_REPO/b.txt" ]]; then
      record move-to-worktree PASS "a worktree was cut; the old messages are there and the next edit left the project folder alone"
    else
      record move-to-worktree FAIL "worktrees $before -> $after; $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 07-moved
  fi
}
