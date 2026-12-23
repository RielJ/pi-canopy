# shellcheck shell=bash
# graft: a feature's review gate (pi-kit RS-1 to RS-4). Sourced by journey.sh, after pi-tree.sh,
# whose TREE_PROMPT and graph helpers it uses.
#
# Only a tree whose HEAD builds can graft: the HEAD's branch is where the nodes' work lands. The
# tree of `pi-tree` has a Discuss HEAD, so its Changes offers no Approve.

journey_graft() {
  ensure_paired
  ensure_project

  local root="" write_a=""
  local header='document.querySelector("[role=dialog] header")'
  local seen="return txt($header ?? document.querySelector('main')).replace(/\\s+/g, ' ').slice(-300);"

  # 1. The chat moves to Build with the tree prompt; the outside write is approved on its card.
  if need add-project build-tree; then
    if new_chat "Plan the graft tree"; then
      root="$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
      ab find label "Message text" fill "$TREE_PROMPT" >/dev/null || true
      ab find role button click --name "Build" --exact >/dev/null || true
      wait_jsf 'return flat().includes("Two children proposed.");' 45 || true
      approve_split || true
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root" >/dev/null
      graph_has "Write a" "Look" && write_a="$(node_id "Write a")"
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$write_a" >/dev/null
      wait_jsf 'return !!document.querySelector("[data-role=card-stepper]");' 45 || true
      click_el 'return all("[data-role=card-stepper] button").find((b) => txt(b).startsWith("Approve"));' || true
      click_el 'return all("[data-role=card-stepper] button").find((b) => /^Send/.test(txt(b)) && !b.disabled);' || true
      ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root" >/dev/null
    fi
    if [[ -n "$write_a" ]] && wait_jsf 'return flat().includes("Tree done: a.txt and b.txt landed.");' 60; then
      record build-tree PASS "HEAD $root builds, and both children are done"
    else
      record build-tree FAIL "HEAD ${root:-none}, Write a ${write_a:-none}: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 02-build-tree
  fi

  # 2. Every node is done: the header offers Approve, and Graft in its place after that.
  if need build-tree approve; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$root?changes=all" >/dev/null
    wait_jsf 'return all("[role=dialog] header button").some((b) => txt(b) === "Approve");' 20 || true
    shot 03-ready
    click_el 'return all("[role=dialog] header button").find((b) => txt(b) === "Approve");' || true
    if wait_jsf "const h = $header; return !!h && txt(h).includes('Approved') && !!h.querySelector('button[aria-label=\"Graft into main\"]');" 15; then
      record approve PASS "header: $(jsf "$seen")"
    else
      record approve FAIL "header: $(jsf "$seen" 2>/dev/null)"
    fi
    shot 04-approved
  fi

  # 3. Graft asks nothing, since the changes are approved, and lands both files.
  if need approve graft; then
    click_el 'return document.querySelector("[role=dialog] header button[aria-label=\"Graft into main\"]");' || true
    if wait_jsf 'return document.body.innerText.includes("Grafted into main");' 30 &&
      git -C "$SCRATCH_REPO" cat-file -e main:a.txt && git -C "$SCRATCH_REPO" cat-file -e main:b.txt; then
      record graft PASS "on main: $(git -C "$SCRATCH_REPO" log -1 --format=%s main | cut -c1-80)"
    else
      record graft FAIL "after Graft: $(jsf 'return txt(document.querySelector("[role=dialog]") ?? document.body).replace(/\s+/g, " ").slice(0, 300);' 2>/dev/null)"
    fi
    shot 05-grafted
  fi
}
