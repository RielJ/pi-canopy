# shellcheck shell=bash
# files: an open Files tab follows the node's folder. Sourced by journey.sh.
#
# The edits come from this script, not from a turn, as they do when the user works in a terminal:
# canopy is told nothing, so only the page's own asking can show them.

journey_files() {
  local tree=""
  local pane='document.querySelector("[role=tabpanel]:not([hidden])") ?? document.body'
  ensure_paired
  ensure_project

  # 1. A Build session has a worktree of its own, and its Files tab is open.
  if need add-project open; then
    if new_chat "Follow the folder"; then
      ab find label "Message text" fill "go on" >/dev/null || true
      ab find role button click --name "Build" --exact >/dev/null || true
      click_el 'return document.querySelector("button[aria-label=Send]:not(:disabled)");' || true
      wait_jsf 'return replies() >= 2;' 45 || true
      tree="$(git -C "$SCRATCH_REPO" worktree list --porcelain | sed -n 's/^worktree //p' | grep -m1 follow-the-folder)"
      click_el 'return all("[role=tab]").find((t) => txt(t).startsWith("Files"));' || true
    fi
    if [[ -n "$tree" ]] && wait_jsf 'return all("[role=tab][aria-selected=true]").some((t) => txt(t).startsWith("Files"));' 10; then
      js 'window.__notReloaded = true' >/dev/null
      record open PASS "Files is open on $(basename "$tree")"
    else
      record open FAIL "worktree '${tree:-none}': $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 02-open
  fi

  # 2. A file made outside a turn shows up, with nothing clicked.
  if need open appears; then
    echo "one" >"$tree/from-terminal.txt"
    if wait_jsf "return window.__notReloaded === true && txt($pane).includes('from-terminal.txt');" 12; then
      record appears PASS "from-terminal.txt is listed"
    else
      record appears FAIL "pane: $(jsf "return txt($pane).slice(0, 300);" 2>/dev/null)"
    fi
    shot 03-appears
  fi

  # 3. An open diff takes the next edit too.
  if need appears diff; then
    click_el 'return all("button").find((b) => (b.getAttribute("aria-label") ?? txt(b)).startsWith("from-terminal.txt"));' || true
    wait_js '!!document.querySelector("[role=region][aria-label=\"Changes in from-terminal.txt\"]")' 10 || true
    echo "second line" >>"$tree/from-terminal.txt"
    if wait_jsf 'return txt(document.querySelector("[role=region][aria-label=\"Changes in from-terminal.txt\"]")).includes("second line");' 12; then
      record diff PASS "the open diff shows the new line"
    else
      record diff FAIL "$(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 04-diff
  fi
}
