# shellcheck shell=bash
# decisions: decision mode on a chat (option1-rewrite.md, "Decision mode", slice 42c).
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# The project's engine is switched to pi in Settings (slice 41), so a new chat's HEAD is a pi
# session with the host's scripted test extension (installed by terminal.sh's install_scripted_pi).
# "confirm it" calls a tool that waits on a yes/no card: "Delete the scratch file?". That card is
# the item the agent waits on, so it replaces the composer as the stepper.

DECISION_CARD="Delete the scratch file?"
STEPPER='document.querySelector("[data-role=card-stepper]")'
MARKERS='document.querySelector("ul[aria-label=\"Waiting on you\"]")'

stepper_text() { jsf "return txt($STEPPER).replace(/\\s+/g, ' ');"; }

# decisions_wait_card SECS: true once the stepper shows the scripted card in place of the composer.
decisions_wait_card() {
  wait_jsf "const s = $STEPPER; return !!s && txt(s).includes($(json "$DECISION_CARD")) && !document.querySelector('textarea[aria-label=\"Message text\"]');" "${1:-30}"
}

journey_decisions() {
  ensure_paired
  ensure_project
  install_scripted_pi

  # 1. Settings → Engine → pi: the project's next trees run on pi.
  if need add-project engine-pi; then
    ab open "$ORIGIN/p/$PROJECT_ID/settings" >/dev/null
    if wait_jsf 'return all("[role=radio]").some((b) => txt(b) === "pi" && !b.disabled);' 15; then
      click_el 'return all("[role=radio]").find((b) => txt(b) === "pi");' || true
    fi
    if wait_js "fetch('/api/projects/$PROJECT_ID/engine').then((r) => r.json()).then((b) => b.engine === 'pi')" 10; then
      record engine-pi PASS "Settings → Engine set new trees to pi"
    else
      record engine-pi FAIL "engine still $(js "fetch('/api/projects/$PROJECT_ID/engine').then((r) => r.text())" 2>/dev/null)"
    fi
    shot 01-engine-pi
  fi

  # 2. A new chat asks the scripted tool's question: the stepper replaces the composer.
  if need engine-pi stepper; then
    ab open "$ORIGIN/p/$PROJECT_ID/chats" >/dev/null
    wait_js "location.pathname === $(json "/p/$PROJECT_ID/chats")" 10 &&
      ab find role button click --name "New chat" >/dev/null &&
      wait_js '!!document.querySelector("[role=dialog] textarea[aria-label=\"First message\"]")' 5 &&
      ab find label "First message" fill "confirm it" >/dev/null &&
      wait_js '!!document.querySelector("[role=dialog] button[aria-label=Send]:not(:disabled)")' 10 &&
      click_el 'return document.querySelector("[role=dialog] button[aria-label=Send]");'
    if decisions_wait_card 45; then
      record stepper PASS "the composer became the stepper: $(stepper_text | head -c 160)"
    else
      record stepper FAIL "no stepper at $(js 'location.pathname' 2>/dev/null); page: $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(-300);' 2>/dev/null)"
    fi
    shot 02-stepper
  fi

  # 3. The transcript keeps a one-line marker at the source instead of a pinned card.
  if need stepper marker; then
    if wait_jsf "return txt($MARKERS).includes($(json "Asked: $DECISION_CARD"));" 10; then
      record marker PASS "marker reads \"$(jsf "return txt($MARKERS).replace(/\\s+/g, ' ');")\""
    else
      record marker FAIL "no marker; after the last row: $(jsf 'return conversation().slice(-300);' 2>/dev/null)"
    fi
  fi

  # 4. Write instead brings the composer back with the hint; Review reopens the stepper.
  if need stepper write-instead; then
    click_el "return all('button', $STEPPER).find((b) => txt(b) === 'Write instead');" || true
    if wait_jsf 'return !!document.querySelector("textarea[aria-label=\"Message text\"]") && all("[role=status]").some((s) => txt(s).includes("1 waiting on you"));' 10; then
      shot 03-write-instead
      click_el 'return all("[role=status] button").find((b) => txt(b) === "Review");' || true
      if decisions_wait_card 10; then
        record write-instead PASS "Write instead showed the composer and \"1 waiting on you\"; Review brought the stepper back"
      else
        record write-instead FAIL "Review did not reopen the stepper"
      fi
    else
      record write-instead FAIL "no composer or hint after Write instead"
    fi
  fi

  # 5. Yes answers the card: the stepper leaves, a receipt replaces the marker, the tool resumes.
  if need stepper answer; then
    click_el "return all('button', $STEPPER).find((b) => txt(b) === 'Yes');" || true
    if wait_jsf "return !$STEPPER && !!document.querySelector('textarea[aria-label=\"Message text\"]') && txt(document.querySelector('[data-decision-receipt]')).includes($(json "Answered $DECISION_CARD")) && conversation().includes('Confirmed.');" 30; then
      record answer PASS "receipt \"$(jsf 'return txt(document.querySelector("[data-decision-receipt]"));')\"; pi answered \"Confirmed.\""
    else
      record answer FAIL "after Yes: stepper $(js "!!$STEPPER" 2>/dev/null); receipt \"$(jsf 'return txt(document.querySelector("[data-decision-receipt]"));' 2>/dev/null)\"; $(jsf 'return conversation().slice(-200);' 2>/dev/null)"
    fi
    shot 04-answered
  fi

  # 6. Phone: the stepper fits the viewport and its header keeps Skip for now and Write instead.
  if need answer phone; then
    ab set viewport 390 844 >/dev/null
    ab find label "Message text" fill "confirm it" >/dev/null &&
      ab find role button click --name "Send" >/dev/null
    if decisions_wait_card 30 &&
      wait_jsf "const s = $STEPPER; const r = s.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && ['Skip for now', 'Write instead', 'Yes'].every((t) => all('button', s).some((b) => txt(b) === t && b.getBoundingClientRect().right <= innerWidth));" 5; then
      record phone PASS "stepper inside 390 px with Skip for now, Write instead and Yes on screen"
    else
      record phone FAIL "stepper $(jsf "const r = $STEPPER?.getBoundingClientRect(); return r ? [r.left, r.right, innerWidth].join(',') : 'missing';" 2>/dev/null)"
    fi
    shot 05-phone
    click_el "return all('button', $STEPPER).find((b) => txt(b) === 'Yes');" || true
    ab set viewport 1280 900 >/dev/null
  fi
}
