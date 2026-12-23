# shellcheck shell=bash
# split: the Ready to build card for a split (sessions-spec.md, BU-8 and SP-1). Sourced by
# journey.sh, after pi-tree.sh, whose TREE_PROMPT and graph helpers it uses.
#
# The HEAD of `pi-tree` proposes two agents. The user renames one, commits the project folder's
# uncommitted file first, and starts them.

BUILD_CARD='all("[data-role=build-card]").at(-1)'
card_text() { jsf "return txt($BUILD_CARD).replace(/\\s+/g, ' ').slice(0, 300);" 2>/dev/null; }
# card_click NAME: click the button of the build card whose text or accessible name starts with NAME.
card_click() {
  wait_jsf "return all('button', $BUILD_CARD).some((b) => (b.getAttribute('aria-label') ?? txt(b)).startsWith($(json "$1")) && !b.disabled);" 15 &&
    click_el "return all('button', $BUILD_CARD).find((b) => (b.getAttribute('aria-label') ?? txt(b)).startsWith($(json "$1")));"
}
# card_says TEXT [SECS]
card_says() { wait_jsf "return txt($BUILD_CARD).includes($(json "$1"));" "${2:-15}"; }

# approve_split: on the open chat, start the proposed agents as they are.
approve_split() {
  card_says "Review" 45 || card_says "Start" 5 || return 1
  if [[ "$(jsf "return txt($BUILD_CARD).includes('Review ');")" == true ]]; then card_click "Review" || return 1; fi
  card_click "Start" && wait_js '!document.querySelector("[data-role=build-card]")' 30
}

journey_split() {
  local root="" work="split-notes-$$.txt"
  ensure_paired
  ensure_project

  # 1. The card offers the split first, and the two places the session can build alone.
  if need add-project card; then
    echo "uncommitted" >"$SCRATCH_REPO/$work"
    if start_chat "$TREE_PROMPT" && card_says "Review 2 agents" 45 &&
      card_says "Own worktree" && card_says "Project folder"; then
      root="$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
      record card PASS "$(card_text)"
    else
      record card FAIL "card: $(card_text)"
    fi
    shot 01-card
  fi

  # 2. The review: one agent gets another title.
  if need card review; then
    card_click "Review 2 agents" || true
    card_says "Split into 2 agents" || true
    shot 02-review
    card_click "Edit Look" || true
    ab find label "Title" fill "Look around" >/dev/null || true
    shot 03-edit
    card_click "Done" || true
    if card_says "Look around" && [[ "$(jsf "return !$BUILD_CARD.querySelector('form');")" == true ]]; then
      record review PASS "$(card_text)"
    else
      record review FAIL "card: $(card_text)"
    fi
  fi

  # 3. Starting asks about the uncommitted file, and commits it.
  if need review uncommitted; then
    card_click "Start 2 agents" || true
    if card_says "uncommitted file" && card_says "$work"; then
      shot 04-uncommitted
      card_click "Commit and start building" || true
      if wait_js '!document.querySelector("[data-role=build-card]")' 30 &&
        git -C "$SCRATCH_REPO" cat-file -e "main:$work"; then
        record uncommitted PASS "main holds $work: $(git -C "$SCRATCH_REPO" log -1 --format=%s main)"
      else
        record uncommitted FAIL "after Commit: $(card_text)"
      fi
    else
      record uncommitted FAIL "no question about $work: $(card_text)"
    fi
  fi

  # 4. The session moved into its own worktree and both agents are on the graph.
  if need uncommitted started; then
    if wait_jsf 'return flat().includes("You are now in your own worktree") && flat().includes("The agents started.");' 45; then
      shot 05-started
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root" >/dev/null
      if graph_has "Write a" "Look around"; then
        record started PASS "HEAD $root moved; Write a and Look around are on its graph"
      else
        record started FAIL "graph: $(graph_cards 2>/dev/null)"
      fi
    else
      record started FAIL "HEAD's chat: $(jsf 'return flat().slice(-400);' 2>/dev/null)"
    fi
    shot 06-graph
  fi
}
