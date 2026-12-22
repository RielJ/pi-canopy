# shellcheck shell=bash
# bg-run: a background run on a pi chat (option1-rewrite.md, "Background runs", slice S42b).
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.
# Uses start_chat from journey.sh.
#
# "plan in the background" calls the scripted `plan_multi` (packages/host/src/features/testing/
# scripted-background-run.ts): it writes a superpowers-shaped run with two members and starts one
# `pi --mode json` child each. Plan A finishes after about 4 s, Plan B after about 9 s.

RUN_CARD='document.querySelector("section[aria-label=\"plan_multi run\"]")'
PEEK='document.querySelector("[role=dialog][aria-label=\"plan_multi run\"]")'

# card_rows: each member row's accessible name, joined with " | ".
card_rows() { jsf "return all('button[aria-label^=\"Peek Plan\"]', $RUN_CARD).map((b) => b.getAttribute('aria-label')).join(' | ');"; }

journey_bg_run() {
  ensure_paired
  ensure_project

  local chat_path=""

  # 1. The tool call becomes a run card with a row per member, and the status line counts it.
  if need add-project card; then
    local t0=$SECONDS
    start_chat "plan in the background"
    if wait_jsf "const c = $RUN_CARD; return !!c && all('button[aria-label^=\"Peek Plan\"]', c).length === 2;" 45; then
      chat_path="$(js 'location.pathname')"
      local card_s=$((SECONDS - t0))
      if wait_jsf 'return all("button").some((b) => (b.getAttribute("aria-label") ?? "").startsWith("plan_multi, "));' 10; then
        record card PASS "card after ${card_s}s; rows: $(card_rows); status line: $(jsf 'return all("button").map((b) => b.getAttribute("aria-label") ?? "").find((l) => l.startsWith("plan_multi, "));')"
      else
        record card FAIL "card drawn after ${card_s}s, but no plan_multi segment on the status line; card: $(jsf "return txt($RUN_CARD).slice(0, 200);")"
      fi
    else
      record card FAIL "no run card at $(js 'location.pathname' 2>/dev/null); after the last row: $(jsf 'return conversation().slice(-300);' 2>/dev/null)"
    fi
    shot 02-card
  fi

  # 2. The node's graph card carries a badge while a member runs.
  if need card graph-badge; then
    local root_id
    root_id="$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root_id" >/dev/null
    if wait_jsf 'return /plan_multi [01]\/2/.test(txt(document.querySelector("[data-testid=background-run-badge]")));' 15; then
      record graph-badge PASS "badge \"$(jsf 'return txt(document.querySelector("[data-testid=background-run-badge]"));')\" on $root_id"
    else
      record graph-badge FAIL "no badge on $root_id: $(jsf 'return all("[data-testid=background-run-badge]").map(txt).join(",") || "none";' 2>/dev/null)"
    fi
    shot 03-graph-badge
    ab open "$ORIGIN$chat_path" >/dev/null
  fi

  # 3. A member row opens the peek: its transcript (the prompt and the read call) and its prompt.
  if need card peek; then
    wait_jsf "return !!$RUN_CARD;" 15 &&
      click_el "return all('button[aria-label^=\"Peek Plan B\"]', $RUN_CARD)[0];"
    # A finished member opens on its output instead.
    wait_jsf "return !!$PEEK;" 15 &&
      click_el "return all('[role=tab]', $PEEK).find((t) => txt(t) === 'Transcript');"
    if wait_jsf "const p = $PEEK; return !!p && txt(p).includes('You are planner B');" 15; then
      click_el "return all('[role=tab]', $PEEK).find((t) => txt(t) === 'Prompt');" || true
      if wait_jsf "return txt($PEEK).includes($(json 'Split the host rewrite into slices'));" 10; then
        record peek PASS "Plan B's transcript, then its prompt"
      else
        record peek FAIL "transcript shown, no prompt: $(jsf "return txt($PEEK).slice(0, 300);" 2>/dev/null)"
      fi
    else
      record peek FAIL "no peek with Plan B's transcript: $(jsf "return txt($PEEK ?? document.body).slice(0, 300);" 2>/dev/null)"
    fi
    shot 04-peek
  fi

  # 4. Once both exit, Compare shows both plans, and the card reads 2 done.
  if need peek compare; then
    click_el "return all('[role=tab]', $PEEK).find((t) => txt(t) === 'Compare');" || true
    if wait_jsf "const p = $PEEK; return !!p && txt(p).includes('Plan A') && txt(p).includes('Plan B') && all('[aria-label\$=\" output\"]', p).filter((o) => /Plan [AB]\\b/.test(txt(o)) && txt(o).includes('Track children in the host')).length === 2;" 30; then
      record compare PASS "both outputs side by side"
    else
      record compare FAIL "outputs: $(jsf "return all('[aria-label\$=\" output\"]', $PEEK).map((o) => txt(o).slice(0, 60)).join(' | ');" 2>/dev/null)"
    fi
    shot 05-compare
    click_el 'return document.querySelector("button[aria-label=\"Close run\"]");' || true
  fi

  # 5. The finished run keeps its card; the status line and the graph badge let go of it.
  if need compare settled; then
    if wait_jsf "return txt($RUN_CARD).includes('2 done') && !all('button').some((b) => (b.getAttribute('aria-label') ?? '').startsWith('plan_multi, '));" 20; then
      record settled PASS "card: $(jsf "return txt($RUN_CARD.querySelector('footer') ?? $RUN_CARD).slice(-60);")"
    else
      record settled FAIL "card: $(jsf "return txt($RUN_CARD).slice(-120);" 2>/dev/null)"
    fi
  fi

  # 6. Phone: the card fits 390 px.
  if need card phone; then
    ab set viewport 390 844 >/dev/null
    if wait_jsf "const r = $RUN_CARD?.getBoundingClientRect(); return !!r && r.left >= 0 && r.right <= innerWidth;" 10; then
      record phone PASS "card inside 390 px"
    else
      record phone FAIL "card $(jsf "const r = $RUN_CARD?.getBoundingClientRect(); return r ? [r.left, r.right, innerWidth].join(',') : 'missing';" 2>/dev/null)"
    fi
    shot 06-phone
    ab set viewport 1280 900 >/dev/null
  fi
}
