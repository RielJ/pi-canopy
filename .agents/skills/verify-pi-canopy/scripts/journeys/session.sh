# shellcheck shell=bash
# session: the slash commands of a main session (sessions-spec.md, step 2a) on a real pi host.
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# The scripted extension registers `/greet`: it asks CONFIRM_TITLE, and Yes sends "say hello".

DRAFT='document.querySelector("textarea[aria-label=\"Message text\"]")?.value'

# type_slash TEXT: type TEXT with real keys, so the list opens as it does for a user.
type_slash() {
  # `fill ""` leaves the old draft in place, so clear it with keys.
  ab find label "Message text" click >/dev/null && ab press Meta+a >/dev/null &&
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
}
