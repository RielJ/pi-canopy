# shellcheck shell=bash
# terminal: the project's Terminal (option1-rewrite.md, "Terminal tab") on a real pi host.
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# The faux instance has no model provider for pi hosts, so the journey installs the host's scripted
# test extension into the throwaway HOME's pi agent dir before the first tab opens. Its replies:
# "say hello" answers "Hello from the script.", "confirm it" calls a tool that waits on a yes/no
# card, and the models are "Scripted" (s1) and "Scripted reasoning" (s2). See
# packages/host/src/features/testing/scripted-extension.ts.

TERMINAL_SCRIPTED_EXTENSION="$REPO/packages/host/src/features/testing/scripted-extension.ts"
TERMINAL_SECTION='document.querySelector("section[aria-label=Terminal]")'

# The scripted extension and model as the throwaway HOME's pi defaults. Hosts read the agent dir
# when a session opens, so this must run before the first tab.
install_scripted_pi() {
  local agent="$SCRATCH_HOME/.pi/agent"
  mkdir -p "$agent/extensions"
  printf 'export { default } from %s;\n' "$(json "$TERMINAL_SCRIPTED_EXTENSION")" >"$agent/extensions/scripted.ts"
  # The faux server reads the same settings.json, but only for its own in-process provider; keep
  # its keys and point pi at the scripted model.
  node -e '
const fs = require("fs");
const file = process.argv[1];
const settings = JSON.parse(fs.readFileSync(file, "utf8"));
fs.writeFileSync(file, JSON.stringify({ ...settings, defaultProvider: "scripted", defaultModel: "s1" }) + "\n");
' "$agent/settings.json"
}

terminal_text() { jsf "return txt($TERMINAL_SECTION);"; }

# terminal_send TEXT EXPECT [SECS]: send TEXT from the tab's composer; true once EXPECT shows.
terminal_send() {
  wait_js '!!document.querySelector("section[aria-label=Terminal] textarea[aria-label=\"Message text\"]")' 10 || return 1
  ab find label "Message text" fill "$1" >/dev/null &&
    ab find role button click --name "Send" >/dev/null || return 1
  wait_jsf "return txt($TERMINAL_SECTION).includes($(json "$2"));" "${3:-30}"
}

model_button_label() {
  jsf 'return document.querySelector("section[aria-label=Terminal] button[aria-label^=\"Model: \"]")?.getAttribute("aria-label") ?? "";'
}

journey_terminal() {
  local tab_path=""
  ensure_paired
  ensure_project
  install_scripted_pi

  # 1. Terminal in the nav, an empty page offers New tab, and New tab opens a chat on a pi session.
  if need add-project open-tab; then
    ab open "$ORIGIN/p/$PROJECT_ID/terminal" >/dev/null
    if wait_jsf 'return all("button").some((b) => txt(b) === "New tab") || /\/terminal\/[^/]+$/.test(location.pathname);' 15; then
      if [[ "$(js '/\/terminal\/[^/]+$/.test(location.pathname)')" != true ]]; then
        click_el 'return all("button").find((b) => txt(b) === "New tab");' || true
      fi
    fi
    if wait_js '/\/terminal\/[^/]+$/.test(location.pathname) && !!document.querySelector("section[aria-label=Terminal] textarea[aria-label=\"Message text\"]")' 30; then
      tab_path="$(js 'location.pathname')"
      record open-tab PASS "New tab opened $tab_path with a composer"
    else
      record open-tab FAIL "no tab chat; at $(js 'location.href' 2>/dev/null): $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(0, 300);' 2>/dev/null)"
    fi
    shot 01-open-tab
  fi

  # 2. A message reaches pi and its reply streams into the transcript.
  if need open-tab send; then
    if terminal_send "say hello" "Hello from the script."; then
      record send PASS "\"say hello\" answered \"Hello from the script.\""
    else
      record send FAIL "no reply; transcript: $(terminal_text 2>/dev/null | tr '\n' ' ' | tail -c 300)"
    fi
    shot 02-send
  fi

  # 3. An extension's confirm dialog becomes a card in the stepper; Yes resumes the tool.
  if need send confirm-card; then
    ab find label "Message text" fill "confirm it" >/dev/null &&
      ab find role button click --name "Send" >/dev/null
    if wait_jsf 'const s = document.querySelector("[data-role=card-stepper]"); return !!s && txt(s).includes("Delete the scratch file?") && all("button", s).some((b) => txt(b) === "Yes");' 30; then
      shot 03-confirm-card
      click_el 'return all("[data-role=card-stepper] button").find((b) => txt(b) === "Yes");' || true
      if wait_jsf "return !document.querySelector('[data-role=card-stepper]') && txt($TERMINAL_SECTION).includes('Confirmed.');" 30; then
        record confirm-card PASS "the stepper asked \"Delete the scratch file?\"; Yes resumed the tool and pi answered \"Confirmed.\""
      else
        record confirm-card FAIL "after Yes: $(terminal_text 2>/dev/null | tr '\n' ' ' | tail -c 300)"
      fi
    else
      record confirm-card FAIL "no card stepper; transcript: $(terminal_text 2>/dev/null | tr '\n' ' ' | tail -c 300)"
    fi
  fi

  # 4. The model picker switches the tab's pi session to another model. The chip shows the short
  #    name, which for the scripted ids is the id: "Scripted reasoning" reads "s2".
  if need send switch-model; then
    click_el 'return document.querySelector("section[aria-label=Terminal] button[aria-label^=\"Model: \"]");' || true
    if wait_jsf 'return all("[role=menuitemradio]").some((e) => txt(e) === "Scripted reasoning");' 10; then
      shot 04-model-menu
      click_el 'return all("[role=menuitemradio]").find((e) => txt(e) === "Scripted reasoning");' || true
    fi
    if wait_jsf 'return (document.querySelector("section[aria-label=Terminal] button[aria-label^=\"Model: \"]")?.getAttribute("aria-label") ?? "").startsWith("Model: s2.");' 15; then
      record switch-model PASS "picker now reads \"$(model_button_label)\""
    else
      record switch-model FAIL "picker reads \"$(model_button_label 2>/dev/null)\""
      ab press Escape >/dev/null 2>&1 || true
    fi
  fi

  # 5. A reload keeps the tab, its transcript and its model.
  if need send reload; then
    ab open "$ORIGIN$tab_path" >/dev/null
    if wait_jsf "const t = txt($TERMINAL_SECTION); return location.pathname === $(json "$tab_path") && t.includes('Hello from the script.') && t.includes('Confirmed.');" 30; then
      local label
      label="$(model_button_label 2>/dev/null)"
      if [[ "${ST_terminal_switch_model:-}" == PASS && "$label" != "Model: s2."* ]]; then
        record reload FAIL "transcript kept, but the model reads \"$label\" after reload"
      else
        record reload PASS "same tab, both replies and \"$label\" after reload"
      fi
    else
      record reload FAIL "after reload at $(js 'location.pathname' 2>/dev/null): $(terminal_text 2>/dev/null | tr '\n' ' ' | tail -c 300)"
    fi
    shot 05-reload
  fi
}
