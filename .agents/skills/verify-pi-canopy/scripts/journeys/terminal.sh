# shellcheck shell=bash
# terminal: the Terminals page (sessions-spec.md, SE-1 to SE-4) on a real pi host.
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# The instance's pi hosts run the scripted test extension, which main-faux.ts installs in the
# throwaway HOME's pi agent dir. Its replies:
# "say hello" answers "Hello from the script.", "confirm it" calls a tool that waits on a yes/no
# card, and the models are "Scripted" (s1) and "Scripted reasoning" (s2). See
# packages/host/src/features/testing/scripted-extension.ts.

SAVED_MESSAGE="Fix the flaky login"

model_button_label() {
  jsf 'return document.querySelector("button[aria-label^=\"Model: \"]")?.getAttribute("aria-label") ?? "";'
}

# save_outside: write a session the way `pi` in a terminal saves one for the scratch repo.
save_outside() {
  local dir id now at
  dir="$SCRATCH_HOME/.pi/agent/sessions/--$(printf %s "${SCRATCH_REPO#/}" | tr / -)--"
  id="$(uuidgen | tr '[:upper:]' '[:lower:]')"
  now="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  at="$(date +%s)000"
  mkdir -p "$dir" &&
    cat >"$dir/$(printf %s "$now" | tr ':.' '--')_$id.jsonl" <<JSONL
{"type":"session","version":3,"id":"$id","timestamp":"$now","cwd":"$SCRATCH_REPO"}
{"type":"message","id":"00000001","parentId":null,"timestamp":"$now","message":{"role":"user","content":[{"type":"text","text":"$SAVED_MESSAGE"}],"timestamp":$at}}
{"type":"message","id":"00000002","parentId":"00000001","timestamp":"$now","message":{"role":"assistant","content":[{"type":"text","text":"The saved reply."}],"api":"scripted","provider":"scripted","model":"s1","usage":{"input":1,"output":1,"cacheRead":0,"cacheWrite":0,"totalTokens":2,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"stop","timestamp":$at}}
JSONL
}

journey_terminal() {
  local session_path=""
  ensure_paired
  ensure_project

  # 1. New session's first message starts a session, which gets the current row in the list.
  if need add-project new-session; then
    if start_chat "say hello" 01-new-session &&
      wait_jsf 'return flat().includes("Hello from the script.");' 30 &&
      wait_js '!!document.querySelector("nav[aria-label=Sessions] a[aria-current=page]")' 10; then
      session_path="$(js 'location.pathname')"
      record new-session PASS "\"say hello\" was answered; the list marks \"$(jsf 'return txt(document.querySelector("nav[aria-label=Sessions] a[aria-current=page]"));')\""
    else
      record new-session FAIL "at $(js 'location.pathname' 2>/dev/null): $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 02-session
  fi

  # 2. An extension's confirm dialog becomes a card in the stepper; Yes resumes the tool.
  if need new-session confirm-card; then
    ab find label "Message text" fill "confirm it" >/dev/null &&
      ab find role button click --name "Send" >/dev/null
    if wait_jsf 'const s = document.querySelector("[data-role=card-stepper]"); return !!s && txt(s).includes("Delete the scratch file?") && all("button", s).some((b) => txt(b) === "Yes");' 30; then
      shot 03-confirm-card
      click_el 'return all("[data-role=card-stepper] button").find((b) => txt(b) === "Yes");' || true
      if wait_jsf 'return !document.querySelector("[data-role=card-stepper]") && flat().includes("Confirmed.");' 30; then
        record confirm-card PASS "the stepper asked \"Delete the scratch file?\"; Yes resumed the tool and pi answered \"Confirmed.\""
      else
        record confirm-card FAIL "after Yes: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
      fi
    else
      record confirm-card FAIL "no card stepper: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
  fi

  # 3. The model picker switches the session's model. The chip shows the short name, which for the
  #    scripted ids is the id: "Scripted reasoning" reads "s2".
  if need new-session switch-model; then
    click_el 'return document.querySelector("button[aria-label^=\"Model: \"]");' || true
    if wait_jsf 'return all("[role=menuitemradio]").some((e) => txt(e) === "Scripted reasoning");' 10; then
      shot 04-model-menu
      click_el 'return all("[role=menuitemradio]").find((e) => txt(e) === "Scripted reasoning");' || true
    fi
    if wait_jsf 'return (document.querySelector("button[aria-label^=\"Model: \"]")?.getAttribute("aria-label") ?? "").startsWith("Model: s2.");' 15; then
      record switch-model PASS "picker now reads \"$(model_button_label)\""
    else
      record switch-model FAIL "picker reads \"$(model_button_label 2>/dev/null)\""
      ab press Escape >/dev/null 2>&1 || true
    fi
  fi

  # 4. A reload keeps the session, its transcript and its model.
  if need new-session reload; then
    ab open "$ORIGIN$session_path" >/dev/null
    if wait_jsf 'return flat().includes("Hello from the script.") && flat().includes("Confirmed.");' 30; then
      local label
      label="$(model_button_label 2>/dev/null)"
      if [[ "${ST_terminal_switch_model:-}" == PASS && "$label" != "Model: s2."* ]]; then
        record reload FAIL "transcript kept, but the model reads \"$label\" after reload"
      else
        record reload PASS "same session, both replies and \"$label\" after reload"
      fi
    else
      record reload FAIL "after reload at $(js 'location.pathname' 2>/dev/null): $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 05-reload
  fi

  # 5. All sessions lists a session `pi` saved in a terminal; opening it makes a canopy session
  #    that shows its messages and goes on in it.
  if need new-session resume-saved; then
    save_outside
    ab open "$ORIGIN/p/$PROJECT_ID/terminal/all" >/dev/null
    if wait_jsf "return all('ul[aria-labelledby=saved-title] button').some((b) => txt(b) === $(json "$SAVED_MESSAGE"));" 20; then
      shot 06-all-sessions
      click_el "return all('ul[aria-labelledby=saved-title] button').find((b) => txt(b) === $(json "$SAVED_MESSAGE"));" || true
      if wait_jsf 'return /\/r\//.test(location.pathname) && flat().includes("The saved reply.");' 30 &&
        send_wait "say hello" "Hello from the script." 30; then
        record resume-saved PASS "the saved session opened with its messages and answered the next one"
      else
        record resume-saved FAIL "at $(js 'location.pathname' 2>/dev/null): $(jsf 'return flat().slice(-300);' 2>/dev/null)"
      fi
    else
      record resume-saved FAIL "no saved row: $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(-300);' 2>/dev/null)"
    fi
    shot 07-resumed
  fi

  # 6. On a phone the list is the page, and a row opens the session full screen.
  if need new-session phone; then
    ab set viewport 390 844 >/dev/null
    ab open "$ORIGIN/p/$PROJECT_ID/terminal" >/dev/null
    if wait_jsf "return location.pathname.endsWith('/terminal') && !!document.querySelector('nav[aria-label=Sessions] a[href=\"$session_path\"]');" 15; then
      shot 08-phone-list
      ab click "nav[aria-label=Sessions] a[href=\"$session_path\"]" >/dev/null
      if wait_jsf "return location.pathname === $(json "$session_path") && document.querySelector('nav[aria-label=Sessions]')?.offsetParent == null && document.documentElement.scrollWidth <= innerWidth;" 15; then
        record phone PASS "the list fills the page at 390 px, and its row opened the session"
      else
        record phone FAIL "at $(js 'location.pathname' 2>/dev/null) after the row"
      fi
      shot 09-phone-session
    else
      record phone FAIL "no session list; at $(js 'location.pathname' 2>/dev/null)"
    fi
    ab set viewport 1280 900 >/dev/null
  fi
}
