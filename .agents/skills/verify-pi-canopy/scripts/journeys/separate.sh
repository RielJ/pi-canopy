# shellcheck shell=bash
# separate: a session starts two sessions, follows them, and closes when both are finished
# (sessions-spec.md, GR-1 to GR-4). Sourced by journey.sh, after split.sh, whose card helpers it
# uses. The scripted steps are in packages/host/src/features/testing/scripted-tree.ts.

STRIP='all("nav").find((n) => txt(n).startsWith("Started "))'

# The transcript stays hidden for a moment while it opens; wait for a row to show before a shot.
transcript_shown() {
  wait_jsf 'return all("[data-row-index]").some((r) => r.checkVisibility({ visibilityProperty: true }));' 10 || true
}

journey_separate() {
  local starter="" search="" export_url="" folder="" named=no title="Find things faster $$"
  ensure_paired
  ensure_project
  # An earlier journey can leave files here, and the card would ask about them.
  git -C "$SCRATCH_REPO" stash -uq 2>/dev/null || true
  # An earlier run merged search.txt: with it on main, Search would have nothing to commit.
  if git -C "$SCRATCH_REPO" cat-file -e main:search.txt 2>/dev/null; then
    git -C "$SCRATCH_REPO" rm -q search.txt && git -C "$SCRATCH_REPO" commit -qm "Remove search"
  fi

  # 1. The card offers separate sessions, and the review lists both.
  if need add-project review; then
    if start_chat "core: build two features" && card_says "Review 2 sessions" 45; then
      starter="$(js 'location.pathname')"
      shot 01-card
      card_click "Review 2 sessions" || true
      if card_says "Start 2 sessions" && card_says "Search" && card_says "Export"; then
        record review PASS "$(card_text)"
      else
        record review FAIL "card: $(card_text)"
      fi
    else
      record review FAIL "card: $(card_text)"
    fi
    shot 02-review
  fi

  # 2. Started: the strip links to both.
  if need review strip; then
    card_click "Start 2 sessions" || true
    if wait_jsf "const s = $STRIP; return !!s && all('a', s).length === 2;" 30; then
      search="$(jsf "return all('a', $STRIP).find((a) => txt(a).startsWith('Search')).getAttribute('href');")"
      export_url="$(jsf "return all('a', $STRIP).find((a) => txt(a).startsWith('Export')).getAttribute('href');")"
      record strip PASS "$(jsf "return txt($STRIP).replace(/\\s+/g, ' ');")"
    else
      record strip FAIL "strip: $(jsf "return txt($STRIP);" 2>/dev/null); card: $(card_text)"
    fi
    shot 03-strip
  fi

  # Its own work is done, so the starter waits; it is not the reader's turn.
  if need strip waiting; then
    if wait_js 'document.body.innerText.includes("Waiting 0/2")' 45; then
      record waiting PASS "Waiting 0/2"
    else
      record waiting FAIL "page: $(js 'document.body.innerText.slice(0, 500)' 2>/dev/null)"
    fi
    shot 03b-waiting
    ab open "$ORIGIN/p/$PROJECT_ID" >/dev/null
    wait_jsf 'return document.querySelectorAll(".react-flow__node").length >= 3;' 20 || true
    shot 03c-tree-page
  fi

  # A task linked to Search on its Overview shows on Search's row in Terminals.
  if need strip linked; then
    local made=""
    made="$(js "fetch('/api/projects/$PROJECT_ID/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), text: $(json "$title") }) }).then((r) => r.status)")"
    ab open "$ORIGIN$search" >/dev/null
    wait_jsf 'return flat().includes("Committed search.txt.");' 60 || true
    click_el 'return all("[role=tab]").find((t) => txt(t).startsWith("Overview"));' || true
    wait_jsf 'return all("button[aria-expanded]").some((b) => txt(b).startsWith("Tasks"));' 10 || true
    click_el 'return all("button[aria-expanded=false]").find((b) => txt(b).startsWith("Tasks"));' || true
    click_el 'return all("button").find((b) => txt(b) === "Link a task");' || true
    wait_jsf "return all('[role=dialog] li button').some((b) => txt(b).startsWith($(json "$title")));" 10 || true
    shot 04a-pick-task
    click_el "return all('[role=dialog] li button').find((b) => txt(b).startsWith($(json "$title")));" || true
    if wait_jsf "return all('nav[aria-label=Sessions] a').some((a) => a.getAttribute('aria-label') === 'Task: ' + $(json "$title"));" 15; then
      record linked PASS "Search's row shows the task"
    else
      record linked FAIL "filed: $made; page: $(jsf 'return txt(document.querySelector("[role=dialog]") ?? document.querySelector("main")).slice(-300);' 2>/dev/null)"
    fi
    shot 04b-linked
  fi

  # 3. Search is merged on its own, and the starting session hears it.
  if need strip merged; then
    ab open "$ORIGIN$search" >/dev/null
    wait_jsf 'return flat().includes("Committed search.txt.");' 60 || true
    shot 04-search
    ab open "$ORIGIN$search?changes=all" >/dev/null
    wait_jsf 'return all("[role=dialog] header button").some((b) => txt(b) === "Approve");' 20 || true
    click_el 'return all("[role=dialog] header button").find((b) => txt(b) === "Approve");' || true
    wait_js '!!document.querySelector("[role=dialog] header button[aria-label=\"Graft into main\"]:not(:disabled)")' 15 || true
    click_el 'return document.querySelector("[role=dialog] header button[aria-label=\"Graft into main\"]");' || true
    wait_jsf 'return document.body.innerText.includes("Grafted into main");' 30 || true
    shot 05-merged
    ab open "$ORIGIN$starter" >/dev/null
    if wait_jsf 'return flat().includes("Search is merged.");' 45 &&
      git -C "$SCRATCH_REPO" cat-file -e main:search.txt; then
      record merged PASS "main holds search.txt, and the starting session said so"
    else
      record merged FAIL "starting session: $(jsf 'return flat().slice(-400);' 2>/dev/null)"
    fi
    transcript_shown
    shot 06-heard
  fi

  # The merge finished the linked task.
  if need merged task-done && need linked task-done; then
    if wait_js "fetch('/api/projects/$PROJECT_ID/tasks').then((r) => r.json()).then(({ tasks }) => tasks.some((t) => t.title === $(json "$title") && t.closed === 'done'))" 15; then
      record task-done PASS "the merge marked '$title' done"
    else
      record task-done FAIL "$(js "fetch('/api/projects/$PROJECT_ID/tasks').then((r) => r.text())" | tail -c 400)"
    fi
  fi

  # 4. Export is closed: the starting session proposes that everything is finished.
  if need merged finished; then
    ab open "$ORIGIN$export_url" >/dev/null
    wait_jsf 'return flat().includes("Committed export.txt.");' 60 || true
    # A shell in Export's worktree: Close says that it ends, and what it runs (SH-9).
    click_el 'return document.querySelector("h1 button");' &&
      wait_jsf 'return all("[role=menuitem]").some((e) => txt(e) === "New shell here");' 5 &&
      ab find role menuitem click --name "New shell here" >/dev/null &&
      wait_js "$SHELL_PANE?.dataset.shellStatus === 'not_started'" 15 || true
    ab focus "[data-shell-status] textarea" >/dev/null || true
    ab press Space >/dev/null
    wait_js "$SHELL_PANE?.dataset.shellStatus === 'attached'" 15 || true
    sleep 1
    ab keyboard type "pwd > /tmp/canopy-shell-$$; sleep 6543" >/dev/null
    ab press Enter >/dev/null
    for _ in $(seq 1 20); do pgrep -f "sleep 6543" >/dev/null && break; sleep 0.5; done
    folder="$(cat "/tmp/canopy-shell-$$" 2>/dev/null)"
    rm -f "/tmp/canopy-shell-$$"
    ab open "$ORIGIN$export_url" >/dev/null
    transcript_shown
    menu_item "Close" || true
    wait_js '!!document.querySelector("[role=alertdialog] [role=radio]")' 10 || true
    wait_jsf 'return txt(document.querySelector("[role=alertdialog]")).includes("which stops sleep 6543.");' 10 && named=yes
    shot 07-names-shell
    click_el 'return document.querySelector("[role=alertdialog] [role=radio][value=abandoned]");' || true
    click_el 'return all("[role=alertdialog] button").find((b) => txt(b).startsWith("Close "));' || true
    wait_js '!document.querySelector("[role=alertdialog]")' 20 || true
    if [[ "$named" == yes && -n "$folder" && "$folder" != "$SCRATCH_REPO" && ! -e "$folder" ]] &&
      ! pgrep -f "sleep 6543" >/dev/null; then
      record shell PASS "Close named the command, then ended it and removed ${folder##*/}"
    else
      record shell FAIL "named: $named, folder '$folder' $([[ -e "$folder" ]] && echo there || echo gone), command $(pgrep -f "sleep 6543" >/dev/null && echo runs || echo ended)"
    fi
    ab open "$ORIGIN$starter" >/dev/null
    if wait_jsf 'return all("section h3").some((h) => txt(h) === "Everything is finished");' 45; then
      record finished PASS "$(jsf "return txt($STRIP).replace(/\\s+/g, ' ');")"
    else
      record finished FAIL "starting session: $(jsf 'return flat().slice(-400);' 2>/dev/null)"
    fi
    transcript_shown
    shot 08-finished
    ab set viewport 390 844 >/dev/null
    transcript_shown
    shot 09-phone
    ab set viewport 1280 900 >/dev/null
  fi

  # 5. Confirming closes the starting session.
  if need finished closed; then
    # Going back from phone width builds the transcript again, which would replace the button
    # between finding it and clicking it. A fresh page has only one.
    ab open "$ORIGIN$starter" >/dev/null
    transcript_shown
    wait_jsf 'return all("button").some((b) => txt(b) === "Close this session" && b.checkVisibility({ visibilityProperty: true }));' 20 || true
    click_el 'return all("button").find((b) => txt(b) === "Close this session");' || true
    if wait_jsf "return !all('button').some((b) => txt(b) === 'Close this session');" 20 &&
      ab open "$ORIGIN$starter" >/dev/null &&
      wait_jsf 'return /Closed/i.test(document.querySelector("main")?.innerText ?? "");' 20; then
      record closed PASS "the starting session is closed"
    else
      record closed FAIL "page: $(jsf 'return txt(document.querySelector("main")).replace(/\s+/g, " ").slice(0, 300);' 2>/dev/null)"
    fi
    transcript_shown
    shot 10-closed
  fi

  # 6. The Tree page leaves all three out, until it is asked for finished sessions.
  if need closed tree-page; then
    local cards='document.querySelectorAll(".react-flow__node").length' all="" left=""
    ab open "$ORIGIN/p/$PROJECT_ID?showMerged=true" >/dev/null
    wait_js "$cards >= 3" 20 || true
    sleep 1
    all="$(js "$cards")"
    shot 11-tree-page-finished
    ab open "$ORIGIN/p/$PROJECT_ID" >/dev/null
    if wait_js "/All roots \\(\\d+\\)/.test(document.body.innerText) && $cards <= $all - 3" 20; then
      left="$(js "$cards")"
      record tree-page PASS "$left cards, $all with finished sessions"
    else
      record tree-page FAIL "$(js "$cards") cards, $all with finished sessions"
    fi
    # The project's Your turn button names its count only while something waits.
    if wait_js '![...document.querySelectorAll("a,button")].some((e) => /^Your turn\s*\d/.test(e.innerText.trim()))' 15; then
      record nobodys-turn PASS "no Your turn count"
    else
      record nobodys-turn FAIL "Your turn still counts a finished session"
    fi
    shot 12-tree-page
  fi
}
