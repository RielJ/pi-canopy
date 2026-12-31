# shellcheck shell=bash
# hand-over: an agent waits for one thing from another. Both sides show what it is; once it is
# handed over the waiting agent starts, while the other one stays open. Sourced by journey.sh, after
# pi-tree.sh and split.sh, whose helpers it uses. The scripted steps are in
# packages/host/src/features/testing/scripted-tree.ts.

# section_says SECTION TEXT: the open lineage panel's SECTION holds TEXT.
section_says() {
  wait_jsf "return txt(panelSection($(json "$1"))).replace(/\\s+/g, ' ').includes($(json "$2"));" 15
}
panel_text() { jsf 'return txt(dialog("Lineage & dependencies")).replace(/\s+/g, " ");' 2>/dev/null; }

journey_hand_over() {
  local graph="" colours="" page=""
  ensure_paired
  ensure_project

  # 1. Colours runs; Page is a draft that waits for one thing from it.
  if need add-project waits; then
    if start_chat "core: hand one thing over" && approve_split; then
      graph="$ORIGIN/p/$PROJECT_ID/r/$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
      ab open "$graph" >/dev/null
      graph_has "Colours" "Page" || true
      colours="$graph/t/$(node_id Colours)"
      page="$graph/t/$(node_id Page)"
    fi
    if [[ -n "$graph" ]] && wait_jsf "const card = $GRAPH_CARD; return txt(card('Page')).includes('Waiting 0/1');" 15; then
      record waits PASS "Page: $(jsf "const card = $GRAPH_CARD; return txt(card('Page')).replace(/\\s+/g, ' ');")"
    else
      record waits FAIL "cards: $(graph_cards 2>/dev/null)"
    fi
  fi
  shot 01-waits

  # 2. The panel names the thing on both sides.
  if need waits owes; then
    ab open "$page" >/dev/null
    menu_item "Lineage & graph" || true
    if section_says "Waits on" "the red, not handed over yet"; then
      shot 02-page-needs
      ab open "$colours" >/dev/null
      menu_item "Lineage & graph" || true
      if section_says "Hands over to" "the red, not handed over yet"; then
        record owes PASS "both sides say: the red, not handed over yet"
      else
        record owes FAIL "Colours: $(panel_text)"
      fi
    else
      record owes FAIL "Page: $(panel_text)"
    fi
    shot 03-colours-owes
    close_dialogs
  fi

  # 3. Colours hands it over: its open panel says so without a reload, and Page runs with it.
  if need owes handed-over; then
    if send_wait "core: hand the red over" "Handed over." 30 &&
      { menu_item "Lineage & graph" || true; } && section_says "Hands over to" "the red, handed over"; then
      shot 04-colours-gave
      ab open "$page" >/dev/null
      if wait_jsf 'return conversation().includes("It is #c00.");' 20; then
        record handed-over PASS "Page started with: It is #c00."
      else
        record handed-over FAIL "Page: $(jsf 'return conversation().slice(-300);' 2>/dev/null)"
      fi
    else
      record handed-over FAIL "Colours: $(panel_text) $(jsf 'return conversation().slice(-300);' 2>/dev/null)"
    fi
    shot 05-page-started
  fi

  # 4. A phone.
  if need handed-over phone; then
    ab set viewport 375 812 >/dev/null
    ab open "$page" >/dev/null
    menu_item "Lineage & graph" || true
    if section_says "Waits on" "the red, handed over" &&
      wait_js 'document.documentElement.scrollWidth <= innerWidth' 5; then
      record phone PASS "375 px: no sideways scroll"
    else
      record phone FAIL "$(panel_text)"
    fi
    shot 06-phone
    ab set viewport 1280 900 >/dev/null
  fi
}
