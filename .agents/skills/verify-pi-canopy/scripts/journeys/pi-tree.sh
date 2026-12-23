# shellcheck shell=bash
# pi-tree: a whole tree on the pi engine (option1-rewrite.md, slice 42).
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
# Uses start_chat from journey.sh.
#
# The prompt "core: grow a tree" plays packages/host/src/features/testing/scripted-tree.ts:
# the HEAD proposes a build child "Write a" and a discuss child "Look" that waits for it. "Write a"
# writes a.txt, then writes outside its worktree, so the guard asks on a card. Once answered it
# reports and lands. "Look" calls start_editing, moves into its own worktree, writes b.txt, reports
# and lands. The HEAD then reports to the user.

TREE_PROMPT="core: grow a tree"

# The graph page's cards (React Flow nodes carry the thread id in data-id).
GRAPH_CARD='(title) => all(".react-flow__node").find((n) => txt(n).includes(title))'

# graph_has TITLE...: true once every TITLE has a card on the open graph page.
graph_has() {
  local titles="" t
  for t in "$@"; do titles="$titles$(json "$t"),"; done
  wait_jsf "const card = $GRAPH_CARD; return [${titles}].every((t) => !!card(t));" 45
}

# node_id TITLE: the thread id of TITLE's card on the open graph page, or empty.
node_id() { jsf "const card = $GRAPH_CARD; return card($(json "$1"))?.getAttribute('data-id') ?? '';"; }

# graph_cards: every card's text on the open graph page, for a FAIL detail.
graph_cards() { jsf 'return all(".react-flow__node").map((n) => txt(n).replace(/\s+/g, " ").slice(0, 40)).join(" | ");'; }

journey_pi_tree() {
  ensure_paired
  ensure_project

  local root="" write_a="" look=""

  # 1. The HEAD proposes two children: both show on the graph below it.
  if need add-project grow; then
    if start_chat "$TREE_PROMPT" && approve_split; then
      root="$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root" >/dev/null
      if graph_has "Write a" "Look"; then
        write_a="$(node_id "Write a")"
        look="$(node_id "Look")"
        record grow PASS "HEAD $root has Write a ($write_a) and Look ($look) on the graph"
      else
        record grow FAIL "no children on $root's graph: $(graph_cards 2>/dev/null)"
      fi
    else
      record grow FAIL "no chat started at $(js 'location.pathname' 2>/dev/null)"
    fi
    shot 02-grow
  fi

  # 2. "Write a" writes outside its worktree: its chat shows the approval in the stepper.
  if need grow approval; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$write_a" >/dev/null
    if wait_jsf 'const s = document.querySelector("[data-role=card-stepper]"); return !!s && txt(s).includes("worktree") && txt(s).includes("acceptance-outside.txt");' 45; then
      record approval PASS "stepper: $(jsf 'return txt(document.querySelector("[data-role=card-stepper]")).replace(/\s+/g, " ").slice(0, 160);')"
    else
      record approval FAIL "no approval stepper on Write a: $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(-300);' 2>/dev/null)"
    fi
    shot 03-approval
  fi

  # 3. The HEAD's dock holds the same ask. Approve it there: the dock drops the ask, the HEAD's
  # transcript keeps it as an answered row, and the child resumes and reports (NY-1, NY-2, NY-4).
  if need approval head-dock; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root" >/dev/null
    local dock='document.querySelector("[data-role=needs-you-dock]")'
    if wait_jsf "const d = $dock; return !!d && txt(d).includes('Write a') && txt(d).includes('acceptance-outside.txt');" 20; then
      shot 04-head-dock
      click_el "return all('button', $dock).find((b) => txt(b) === 'Approve');" || true
      wait_jsf "return all('button', $dock).some((b) => /^Send/.test(txt(b)) && !b.disabled);" 5 || true
      click_el "return all('button', $dock).find((b) => /^Send/.test(txt(b)));" || true
      if wait_jsf "return !(txt($dock ?? document.createElement('i')).includes('acceptance-outside.txt')) && all('[data-role=needs-you-answered]').some((r) => txt(r).includes('Approved'));" 20; then
        record head-dock PASS "answered from the HEAD: $(jsf 'return txt(document.querySelector("[data-role=needs-you-answered]")).replace(/\s+/g, " ").slice(0, 160);')"
      else
        record head-dock FAIL "after Send: dock $(jsf "return txt($dock ?? document.createElement('i')).replace(/\\s+/g, ' ').slice(0, 200);" 2>/dev/null); answered rows $(js 'document.querySelectorAll("[data-role=needs-you-answered]").length' 2>/dev/null)"
      fi
    else
      record head-dock FAIL "no dock on the HEAD's chat: $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(-300);' 2>/dev/null)"
    fi
    shot 04-head-answered
  fi

  if need head-dock approve; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$write_a" >/dev/null
    if wait_jsf 'return !document.querySelector("[data-role=card-stepper]") && flat().includes("Wrote a.txt");' 30; then
      record approve PASS "Write a reported after the HEAD's approval"
    else
      record approve FAIL "after the HEAD's approval: stepper $(js '!!document.querySelector("[data-role=card-stepper]")' 2>/dev/null); $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 04-approved
  fi

  # 4. "Look" moves into its own worktree before it edits.
  if need grow discuss-edit; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$look" >/dev/null
    if wait_jsf 'return flat().includes("You are now in your own worktree") && flat().includes("Wrote b.txt");' 45; then
      record discuss-edit PASS "Look moved: $(jsf 'const c = flat(); const i = c.indexOf("You are now in your own worktree"); return c.slice(i, i + 120).replace(/\s+/g, " ");')"
    else
      record discuss-edit FAIL "Look's chat: $(jsf 'return flat().slice(0, 600);' 2>/dev/null)"
    fi
    shot 05-discuss-edit
  fi

  # 5. Both reports reach the HEAD, which reports to the user.
  if need discuss-edit head-report; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root" >/dev/null
    if wait_jsf 'return flat().includes("Tree done: a.txt and b.txt landed.");' 45; then
      record head-report PASS "HEAD reported after both children"
    else
      record head-report FAIL "HEAD's chat: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 06-head-report
  fi

  # 6. Both nodes have landed: the HEAD's Changes still groups their files by node (RV-1 to RV-3).
  if need head-report changes; then
    click_el 'return all("button").find((b) => txt(b) === "Changes");' || true
    local files='document.querySelector("[role=dialog] nav[aria-label=\"Changed files\"]")'
    if wait_jsf "const n = $files; return !!n && ['Write a', 'a.txt', 'Look', 'b.txt'].every((t) => txt(n).includes(t));" 20; then
      record changes PASS "after landing: $(jsf "return txt($files).replace(/\\s+/g, ' ').slice(0, 200);")"
    else
      record changes FAIL "HEAD's Changes: $(jsf 'return txt(document.querySelector("[role=dialog]") ?? document.querySelector("main")).replace(/\s+/g, " ").slice(0, 300);' 2>/dev/null)"
    fi
    shot 07-changes
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root" >/dev/null
    wait_jsf 'return flat().includes("Tree done: a.txt and b.txt landed.");' 20 || true
  fi

  # 7. Fork the HEAD from Thread actions: a new node below it, with the HEAD's conversation.
  if need head-report fork; then
    menu_item "Fork conversation"
    if wait_jsf 'return all("button", dialog("Fork conversation")).some((b) => txt(b) === "Manual draft");' 5 &&
      ab find label "Focus / split hint (optional)" fill "Pi fork" >/dev/null &&
      ab find role button click --name "Manual draft" >/dev/null &&
      wait_jsf 'return document.body.innerText.includes("Forked “Pi fork”");' 20; then
      close_dialogs
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root" >/dev/null
      graph_has "Pi fork" || true
      local fork
      fork="$(node_id "Pi fork")"
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$fork" >/dev/null
      # Transcript rows, not the Outline (it sits in the same Conversation section).
      local rows='all("[data-row-key]").map((r) => txt(r).replace(/\s+/g, " "))'
      if wait_jsf "const rows = $rows; return rows.some((r) => r.includes($(json "$TREE_PROMPT"))) && rows.some((r) => r.includes('All done.'));" 20; then
        record fork PASS "Pi fork ($fork) below the HEAD carries its conversation ($(jsf "return $rows.length;") rows)"
      else
        record fork FAIL "Pi fork ($fork) opened without the HEAD's conversation: $(jsf "return $rows.join(' | ').slice(0, 200);" 2>/dev/null)"
      fi
    else
      record fork FAIL "no Forked “Pi fork” toast: $(jsf 'return txt(document.querySelector("[role=dialog]") ?? document.body).replace(/\s+/g, " ").slice(-200);' 2>/dev/null)"
      close_dialogs
    fi
    shot 08-fork
  fi

  # 8. Comment on a.txt from the HEAD's Changes: the draft survives a reload, and Send reopens
  # "Write a", whose line it is, with the comment as a review card (RV-4 to RV-9). Last, because it
  # starts a turn on a node that had landed.
  if need changes review; then
    local note="Say why this file is needed."
    local bar='all("[role=dialog] button").find((b) => txt(b) === "Send")'
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root?changes=all" >/dev/null
    wait_jsf 'return all("[role=dialog] nav[aria-label=\"Changed files\"] button").some((b) => txt(b).includes("a.txt"));' 20 || true
    click_el 'return all("[role=dialog] nav[aria-label=\"Changed files\"] button").find((b) => txt(b).includes("a.txt"));' || true
    wait_jsf 'return !!document.querySelector("article[aria-label=\"a.txt\"] [data-line-handle]");' 10 || true
    click_el 'return document.querySelector("article[aria-label=\"a.txt\"] [data-line-handle]");' || true
    ab find label "Comment" fill "$note" --exact >/dev/null || true
    click_el 'return all("[role=dialog] button").find((b) => txt(b) === "Add comment");' || true
    wait_jsf "return !!($bar);" 10 || true
    # The draft is saved shortly after the change.
    sleep 1.5
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root?changes=all" >/dev/null
    if wait_jsf "return !!($bar) && txt(document.querySelector('[role=dialog]')).includes('1 comment on 1 file');" 20; then
      shot 09-review-draft
      click_el "return $bar;" || true
      wait_jsf 'return document.body.innerText.includes("Sent 1 comment");' 15 || true
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$write_a" >/dev/null
      if wait_jsf "const c = all('[data-role=review]').at(-1); return !!c && txt(c).includes('a.txt:1') && txt(c).includes($(json "$note"));" 30; then
        record review PASS "Write a got: $(jsf 'return txt(all("[data-role=review]").at(-1)).replace(/\s+/g, " ").slice(0, 160);')"
      else
        record review FAIL "no review card on Write a: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
      fi
    else
      record review FAIL "no draft after a reload: $(jsf 'return txt(document.querySelector("[role=dialog]") ?? document.body).replace(/\s+/g, " ").slice(0, 300);' 2>/dev/null)"
    fi
    shot 09-review
  fi
}
