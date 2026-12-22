# shellcheck shell=bash
# improve: a feature on the Grow page, from the idea to Done (FR-I1, FR-I11, FR-I12).
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
#
# The prompt "core: plan a dark mode" plays packages/host/src/features/testing/scripted-tree.ts:
# the driver calls launch_tree, which asks on a card. After the yes it calls propose_complete, so
# the Feature complete card shows in its chat and on its row.

IMPROVE_PROMPT="core: plan a dark mode"
IMPROVE_STEPPER='document.querySelector("[data-role=card-stepper]")'
COMPLETE_CARD='all("section").find((s) => txt(s).startsWith("Feature ready to confirm"))'

# improve_row ID: page code for the Grow list row of the driver ID.
improve_row() { printf 'all("ul[aria-label=\\"Grow threads\\"] > li").find((li) => li.querySelector("a[href$=\\"/improve/t/%s\\"]"))' "$1"; }

journey_improve() {
  ensure_paired
  ensure_project

  local driver="" row="" tree=""

  # 1. Start on the Grow page opens the driver's chat, and its plan waits on a card.
  if need add-project start; then
    ab open "$ORIGIN/p/$PROJECT_ID/improve" >/dev/null
    wait_jsf 'return !!document.querySelector("textarea[aria-label=\"Change description\"]");' 15 || true
    ab find label "Change description" fill "$IMPROVE_PROMPT" >/dev/null || true
    wait_jsf 'return !!document.querySelector("button[aria-label=Send]:not(:disabled)");' 10 || true
    click_el 'return document.querySelector("button[aria-label=Send]");' || true
    if wait_jsf "const s = $IMPROVE_STEPPER; return location.pathname.includes('/improve/t/') && !!s && txt(s).includes('Launch \"Dark mode\"?');" 45; then
      driver="$(js "location.pathname.split('/improve/t/')[1] ?? ''")"
      row="$(improve_row "$driver")"
      record start PASS "driver $driver asks: $(jsf "return txt($IMPROVE_STEPPER).replace(/\\s+/g, ' ').slice(0, 120);")"
    else
      record start FAIL "at $(js 'location.pathname' 2>/dev/null): $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(-300);' 2>/dev/null)"
    fi
    shot 02-launch-card
  fi

  # 2. Yes launches the tree. The driver hears of it and proposes the feature as complete.
  if need start propose; then
    click_el "return all('button', $IMPROVE_STEPPER).find((b) => txt(b) === 'Yes');" || true
    if wait_jsf "const c = $COMPLETE_CARD; return !$IMPROVE_STEPPER && !!c && txt(c).includes('Dark mode shipped in one tree.') && !txt(document.querySelector('main')).includes('No result');" 45; then
      record propose PASS "the chat shows: $(jsf "return txt($COMPLETE_CARD).replace(/\\s+/g, ' ');")"
    else
      record propose FAIL "no Feature complete card, or a call lost its result: $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(-400);' 2>/dev/null)"
    fi
    shot 03-propose
  fi

  # 3. The Grow list row: Needs you, the launched tree's progress, and its links.
  if need propose row; then
    ab open "$ORIGIN/p/$PROJECT_ID/improve" >/dev/null
    if wait_jsf "const li = $row; return !!li && txt(li).includes('nodes done') && txt(li).includes('Feature graph') && !!li.querySelector('[data-status=needs_you]') && txt(li).includes('Confirm feature complete');" 20; then
      tree="$(jsf "return all('a', $row).find((a) => txt(a) === 'Feature graph').getAttribute('href').split('/r/')[1] ?? '';")"
      record row PASS "tree $tree; row: $(jsf "return txt($row).replace(/\\s+/g, ' ').slice(0, 200);")"
    else
      record row FAIL "row: $(jsf "return txt($row).replace(/\\s+/g, ' ');" 2>/dev/null)"
    fi
    shot 04-row
  fi

  # 4. A phone: the row and its Confirm button fit the width.
  if need row phone; then
    ab set viewport 390 844 >/dev/null
    if wait_jsf "const b = all('button', $row).find((e) => txt(e) === 'Confirm feature complete'); const r = b?.getBoundingClientRect(); return !!r && r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;" 5; then
      record phone PASS "the row and Confirm fit 390 px"
    else
      record phone FAIL "scrollWidth $(js 'document.documentElement.scrollWidth' 2>/dev/null) at 390 px"
    fi
    shot 05-phone
    ab set viewport 1280 900 >/dev/null
  fi

  # 5. The launched tree is a tree of its own: its HEAD got the brief.
  if need row launched; then
    ab open "$ORIGIN/p/$PROJECT_ID/r/$tree/t/$tree" >/dev/null
    if wait_jsf 'return flat().includes("scripted: dark mode") && replies() > 0;' 30; then
      record launched PASS "HEAD $tree got the brief and answered"
    else
      record launched FAIL "HEAD's chat: $(jsf 'return flat().slice(0, 300);' 2>/dev/null)"
    fi
    shot 06-launched
  fi

  # 6. Confirm: the card leaves and the driver is Done, also after a reload.
  if need row confirm; then
    ab open "$ORIGIN/p/$PROJECT_ID/improve" >/dev/null
    wait_jsf "return !!$row && txt($row).includes('Confirm feature complete');" 15 || true
    click_el "return all('button', $row).find((b) => txt(b) === 'Confirm feature complete');" || true
    local done_row="const li = $row; return !!li && !!li.querySelector('[data-status=done]') && !txt(li).includes('Confirm feature complete');"
    if wait_jsf "$done_row" 20 && ab open "$ORIGIN/p/$PROJECT_ID/improve" >/dev/null && wait_jsf "$done_row" 20; then
      record confirm PASS "row: $(jsf "return txt($row).replace(/\\s+/g, ' ').slice(0, 160);")"
    else
      record confirm FAIL "row: $(jsf "return txt($row).replace(/\\s+/g, ' ');" 2>/dev/null)"
    fi
    shot 07-done
  fi
}
