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

# What an open menu, sheet or dialog can leave behind on the page: `faults` lists it, empty when the
# page is free. Overlays render at the end of <body>, outside the chat that opened them.
OVERLAYLIB='
const OVERLAYS = "[role=menu], [role=dialog], [role=alertdialog], [data-slot$=-overlay], [data-radix-popper-content-wrapper]";
const openOverlays = () => all(OVERLAYS).filter((e) => e.checkVisibility({ visibilityProperty: true }));
const shownChat = () => all("[data-chat-pane]").find((e) => e.checkVisibility());
const faults = () => {
  const found = openOverlays().map((e) => "on screen: " + (e.getAttribute("role") ?? e.dataset.slot ?? "popper") + " " + txt(e).slice(0, 40));
  const body = getComputedStyle(document.body);
  if (body.pointerEvents === "none") found.push("body takes no taps");
  if (document.body.hasAttribute("data-scroll-locked") || body.overflowY === "hidden") found.push("scroll locked");
  for (let e = shownChat() ?? document.querySelector("main"); e; e = e.parentElement) {
    if (e.inert || e.getAttribute("aria-hidden") === "true") found.push("page hidden from readers at " + e.tagName);
  }
  const focused = document.activeElement;
  if (focused && focused !== document.body && !focused.checkVisibility()) found.push("focus on a hidden " + focused.tagName);
  return found.join("; ");
};
'

# leaves_no_overlay NAME OPEN: records overlay-NAME. On a phone: chat B, the list, chat A; OPEN (a
# function) opens something there; then the browser's Back twice, to the list and to B, and A again
# from the list. Nothing of the overlay may be left anywhere, and A must still take text.
leaves_no_overlay() {
  local step="overlay-$1" at_list at_b at_a typed back="/$RANDOM"
  ab open "$ORIGIN$CHAT_B" >/dev/null
  wait_jsf "$OVERLAYLIB return !!shownChat();" 15 || true
  to_session_list && open_row "$CHAT_A" || { record "$step" FAIL "cannot reach chat A: a fault of the journey"; return; }
  "$2" || true
  if ! wait_jsf "$OVERLAYLIB return openOverlays().length > 0;" 5; then
    record "$step" FAIL "it did not open"
    return
  fi
  sleep 0.5
  shot "$step-open"
  ab back >/dev/null
  wait_js 'location.pathname.endsWith("/terminal")' 10 || true
  sleep 0.7
  at_list="$(jsf "$OVERLAYLIB return faults();")"
  ab back >/dev/null
  wait_js "location.pathname === $(json "$CHAT_B")" 10 || true
  sleep 0.7
  at_b="$(jsf "$OVERLAYLIB return faults();")"
  shot "$step-left"
  to_session_list && open_row "$CHAT_A" || true
  sleep 0.7
  at_a="$(jsf "$OVERLAYLIB return faults();")"
  shot "$step-back"
  # A real tap and real keys: a trap or a lock would take them.
  click_el "$OVERLAYLIB return all('textarea[aria-label=\"Message text\"]', shownChat())[0];" || true
  ab keyboard type "$back" >/dev/null
  typed="$(jsf "$OVERLAYLIB const box = all('textarea[aria-label=\"Message text\"]', shownChat())[0]; return !!box && box === document.activeElement && box.value.includes('$back');")"
  if [[ -z "$at_list$at_b$at_a" && "$typed" == true ]]; then
    record "$step" PASS "gone at the list, in the other chat and back in this one, which takes text"
  else
    record "$step" FAIL "list: ${at_list:-ok}; other chat: ${at_b:-ok}; back: ${at_a:-ok}; takes text: $typed"
  fi
}

# to_session_list, open_row PATH: by the links a reader taps, so the app stays loaded.
# The link is in the sticky header, on screen already: click_el would centre it, which scrolls the
# chat being left.
to_session_list() {
  [[ "$(jsf "$OVERLAYLIB
all('[data-verify-target]').forEach((e) => e.removeAttribute('data-verify-target'));
const link = all('a', shownChat()).find((a) => txt(a) === 'Sessions');
link?.setAttribute('data-verify-target', '');
return !!link;")" == true ]] && ab click '[data-verify-target]' >/dev/null &&
    wait_js 'location.pathname.endsWith("/terminal")' 10
}
open_row() {
  local path
  path="$(json "$1")"
  wait_jsf "return all('nav[aria-label=Sessions] a').some((a) => a.pathname === $path);" 10 &&
    click_el "return all('nav[aria-label=Sessions] a').find((a) => a.pathname === $path);" &&
    wait_jsf "$OVERLAYLIB return location.pathname === $path && !!shownChat() && !!all('[data-row-key]', shownChat())[0];" 15
}

open_message_menu() { click_el "$OVERLAYLIB return all('button[aria-label=\"Message actions\"]', shownChat()).find((b) => b.checkVisibility());"; }
open_title_menu() { click_el "$OVERLAYLIB return all('h1 button', shownChat())[0];"; }
open_outline_sheet() { click_el "$OVERLAYLIB return all('button[aria-label=Outline]', shownChat()).find((b) => b.checkVisibility());"; }
open_actions_menu() { click_el "$OVERLAYLIB return all('button[aria-label=\"Thread actions\"]', shownChat())[0];"; }
open_fork_sheet() {
  open_actions_menu && wait_jsf 'return all("[role=menuitem]").some((e) => txt(e) === "Fork conversation");' 5 &&
    click_el 'return all("[role=menuitem]").find((e) => txt(e) === "Fork conversation");' &&
    wait_jsf 'return !!dialog("Fork conversation");' 5
}
open_lineage_panel() {
  open_actions_menu && wait_jsf 'return all("[role=menuitem]").some((e) => txt(e).startsWith("Lineage"));' 5 &&
    click_el 'return all("[role=menuitem]").find((e) => txt(e).startsWith("Lineage"));' &&
    wait_js '!!document.querySelector("[role=dialog]")' 5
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

  # 6. On a phone the chats visited last stay mounted. What was open in one stays behind with it.
  if need commands overlays; then
    CHAT_A="$(js 'location.pathname')"
    if new_chat "the other chat"; then
      CHAT_B="$(js 'location.pathname')"
      ab set viewport 390 844 >/dev/null
      leaves_no_overlay message-menu open_message_menu
      leaves_no_overlay title-menu open_title_menu
      leaves_no_overlay outline-sheet open_outline_sheet
      leaves_no_overlay actions-menu open_actions_menu
      leaves_no_overlay fork-sheet open_fork_sheet
      leaves_no_overlay lineage-panel open_lineage_panel
      ab set viewport 1280 900 >/dev/null
    else
      record overlays FAIL "no second chat"
    fi
  fi
}
