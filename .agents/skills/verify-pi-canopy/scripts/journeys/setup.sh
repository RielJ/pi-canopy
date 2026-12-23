# shellcheck shell=bash
# setup: first-time project setup (pi-kit PS-1, PS-1a, PS-2, PS-4 to PS-6; sessions spec EX-3).
# Sourced by journey.sh.
#
# Two extensions each make a folder in `~/loaded` when pi loads them: `footer` only sets pi's footer,
# so setup offers to switch it off, and `greeter` adds a tool. A new session then loads only one.
#
# `ensure_project` left the setup page with Finish later, so this journey opens it where it stopped.
# The scratch repo gets a test script and a `.env` git ignores: one to detect, one to copy. The
# install command copies `.env` to `.env.installed`, so a worktree that has both ran it after the
# copy. Setup is answered once per project: a second run on the same instance fails `steps`.

# setup_step TITLE: true once the step TITLE is open.
setup_step() {
  wait_jsf "return all('nav[aria-label=\"Setup steps\"] [aria-current=step]').some((b) => b.getAttribute('aria-label').includes($(json "$1")));" 10
}
setup_press() { click_el "return all('footer button').find((b) => txt(b).startsWith($(json "$1")) && !b.disabled);"; }
setup_seen() { jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(0, 400);'; }

# setup_extension NAME CODE: a global extension that leaves `~/loaded/NAME` behind once pi loads it.
setup_extension() {
  mkdir -p "$SCRATCH_HOME/.pi/agent/extensions"
  cat >"$SCRATCH_HOME/.pi/agent/extensions/$1.ts" <<EOF
import { mkdirSync } from "node:fs";
export default (pi) => {
  mkdirSync($(json "$SCRATCH_HOME/loaded/$1"), { recursive: true });
  $2
};
EOF
}

journey_setup() {
  ensure_paired
  ensure_project

  # 1. Pi is the only harness, so its step answers itself (PS-1b) and setup opens on Skills.
  if need add-project steps; then
    (
      cd "$SCRATCH_REPO" && echo '{"name":"verify","private":true,"scripts":{"test":"true"}}' >package.json &&
        echo '.env*' >.gitignore && echo 'KEY=verify' >.env && git add package.json .gitignore &&
        git -c user.name=verify -c user.email=verify@example.com commit -qm "a project to set up"
    ) || true
    setup_extension footer 'pi.on("session_start", (_event, ctx) => ctx.ui.setFooter(undefined));'
    setup_extension greeter 'pi.registerTool({ name: "greet", label: "Greet", description: "Says hello.", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "hello" }], details: {} }) });'
    ab open "$ORIGIN/p/$PROJECT_ID/setup" >/dev/null
    if setup_step "Skills" && shot 03-skills && setup_press "Skip" &&
      setup_step "Extensions" &&
      wait_jsf 'const card = document.querySelector("section[aria-label=\"1 extension doesn’t fit canopy\"]"); return !!card && txt(card).includes("global:footer") && txt(card).includes("Only changes pi");' 15 &&
      shot 04-extensions &&
      click_el 'return all("button").find((b) => txt(b) === "Switch it off");' &&
      wait_jsf 'const on = (name) => [...document.querySelectorAll("label")].find((l) => txt(l) === name)?.control?.getAttribute("aria-checked"); return on("global:footer") === "false" && on("global:greeter") === "true" && !document.querySelector("section[aria-label*=\"fit canopy\"]");' 10 &&
      shot 04-extensions-accepted && setup_press "Save and continue" && setup_step "Checks"; then
      record steps PASS "Harness skipped itself; footer proposed off and accepted; on Checks"
    else
      record steps FAIL "at $(js 'location.pathname' 2>/dev/null): $(setup_seen 2>/dev/null)"
    fi
  fi

  # 2. The setup agent proposes a lint command (PS-1a); its own write is refused, and Accept fills
  # the field.
  if need steps agent; then
    local lint='[role=group][aria-label="Setup agent: Lint, true --lint"]'
    if click_el 'return all("button").find((b) => txt(b) === "Propose a setup");' &&
      wait_jsf "return !!document.querySelector($(json "$lint")) && txt(document.body).includes(\"I proposed a lint command.\");" 30 &&
      shot 05-proposal &&
      click_el "return [...document.querySelectorAll($(json "$lint button"))].find((b) => txt(b) === \"Accept\");" &&
      wait_jsf 'return [...document.querySelectorAll("label")].find((l) => txt(l) === "Lint")?.control?.value === "true --lint";' 10 &&
      [[ ! -e "$SCRATCH_REPO/setup-agent-wrote.txt" ]]; then
      record agent PASS "proposed, accepted into Lint; its write was refused"
    else
      record agent FAIL "$(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(0, 900);' 2>/dev/null); $(ls "$SCRATCH_REPO" | tr '\n' ' ')"
    fi
  fi

  # 3. Checks come filled in from package.json, and the worktree step offers the ignored `.env`.
  if need steps detected; then
    local test_command
    test_command="$(jsf 'return [...document.querySelectorAll("label")].find((l) => txt(l) === "Test")?.control?.value ?? "";')"
    shot 06-checks
    setup_press "Save and continue" || true
    setup_step "Worktree" || true
    ab find label "Install command" fill "cp .env .env.installed" >/dev/null || true
    shot 07-worktree
    if [[ "$test_command" == *test* ]] &&
      [[ "$(jsf 'return all("ul[aria-label=\"Files to copy\"] label").some((l) => txt(l) === ".env" && !!l.querySelector("[data-state=checked]"));')" == true ]] &&
      setup_press "Save and finish" &&
      wait_jsf 'return all("ul[aria-label=Setup] li").length === 5;' 10; then
      record detected PASS "test: $test_command; .env ticked; summary shows"
    else
      record detected FAIL "test: '$test_command'; $(setup_seen 2>/dev/null)"
    fi
    shot 08-summary
  fi

  # 4. Settings holds the same values, and no longer asks to finish.
  if need detected in-settings; then
    ab open "$ORIGIN/p/$PROJECT_ID/settings" >/dev/null
    if wait_jsf 'const v = (name) => [...document.querySelectorAll("label")].find((l) => txt(l) === name)?.control?.value ?? "";
return v("Install command") === "cp .env .env.installed" && v("Test").includes("test") && !document.querySelector("aside[aria-label=\"Project setup\"]");' 15; then
      record in-settings PASS "Settings shows the test and install commands"
    else
      record in-settings FAIL "$(setup_seen 2>/dev/null)"
    fi
    click_el 'return [...document.querySelectorAll("label")].find((l) => txt(l) === "Install command");' || true
    shot 09-settings
  fi

  # 5. A chat moved to Build gets a worktree with `.env` copied and the install command run.
  if need detected worktree; then
    local path="" deadline
    rm -rf "$SCRATCH_HOME/loaded"
    if new_chat "Plan the setup tree"; then
      ab find label "Message text" fill "Build the setup tree" >/dev/null || true
      ab find role button click --name "Build" --exact >/dev/null || true
      deadline=$((SECONDS + 30))
      while [[ -z "$path" ]] && ((SECONDS < deadline)); do
        while IFS= read -r one; do
          [[ "$one" != "$SCRATCH_REPO" && -f "$one/.env" && -f "$one/.env.installed" ]] && path="$one"
        done < <(git -C "$SCRATCH_REPO" worktree list --porcelain | sed -n 's/^worktree //p')
        sleep 0.5
      done
    fi
    local loaded
    loaded="$(ls "$SCRATCH_HOME/loaded" 2>/dev/null | tr '\n' ' ')"
    if [[ "$loaded" == "greeter " ]]; then
      record not-loaded PASS "the new session loaded greeter and not footer, which setup switched off"
    else
      record not-loaded FAIL "loaded: '$loaded'"
    fi
    # Other journeys on this instance start without them.
    rm -f "$SCRATCH_HOME/.pi/agent/extensions/"{footer,greeter}.ts
    if [[ -n "$path" ]]; then
      record worktree PASS "$path has .env and .env.installed"
    else
      record worktree FAIL "worktrees: $(git -C "$SCRATCH_REPO" worktree list | tr '\n' ' '); $(jsf 'return flat().slice(-200);' 2>/dev/null)"
    fi
    shot 10-worktree
  fi
}
