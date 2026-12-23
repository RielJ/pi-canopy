# shellcheck shell=bash
# panes: sessions side by side in Terminals (sessions-spec.md, PA-1 to PA-7) on a real pi host.
# Sourced by journey.sh, which defines record, need, shot, js, jsf, wait_jsf, click_el and the rest.

PANES='[...document.querySelectorAll("[data-pane]")].filter((p) => p.getBoundingClientRect().width > 0)'
FOCUSED='document.querySelector("[data-pane=focused]")'

# panes_text: one line per visible pane, for a failure's detail.
panes_text() {
  jsf "return $PANES.map((p) => (p.dataset.pane || 'pane') + ': ' + txt(p).replace(/\\s+/g, ' ').slice(0, 80)).join(' | ');" 2>/dev/null
}

# pane_key KEY: Ctrl-a, then KEY (PA-6).
pane_key() { ab press Control+a >/dev/null && ab press "$1" >/dev/null; }

# ROW_ON_SCREEN: true when a transcript row shows between the header and the composer.
ROW_ON_SCREEN='[...document.querySelectorAll("[data-row-index]")].some((e) => { const r = e.getBoundingClientRect(); return e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.height > 0 && r.bottom > 120 && r.top < innerHeight - 200; })'

# rows_text: where the transcript's rows are, for a failure's detail.
rows_text() {
  jsf 'return `scroll ${scrollY} of ${document.documentElement.scrollHeight}; rows ` + [...document.querySelectorAll("[data-row-index]")].map((e) => { const r = e.getBoundingClientRect(); return `${e.dataset.rowIndex}@${Math.round(r.top)}+${Math.round(r.height)} ${getComputedStyle(e).visibility}`; }).join(" ") + "; list " + [...document.querySelectorAll("[data-testid=virtuoso-item-list]")].map((e) => e.getAttribute("style")).join(" | ");' 2>/dev/null
}

journey_panes() {
  local first="" second=""
  ensure_paired
  ensure_project
  ab set viewport 1440 900 >/dev/null

  # 1. Split opens a new session beside the open one; its first message starts it in that pane.
  if need add-project split; then
    if new_chat "panes: left"; then
      first="$(js 'location.pathname')"
      # An earlier run on this instance can have left a second pane.
      while [[ "$(js "$PANES.length")" -gt 1 ]]; do
        click_el "return $PANES.find((p) => p.dataset.pane !== 'focused').querySelector('[aria-label=\"Close pane\"]');" || break
        sleep 0.3
      done
      click_el 'return all("button").find((b) => (b.getAttribute("aria-label") ?? "").startsWith("Split"));' || true
      wait_js "$PANES.length === 2 && !!$FOCUSED.querySelector('textarea[aria-label=\"First message\"]')" 10 || true
      shot 01-split
      ab find label "First message" fill "panes: right" >/dev/null
      wait_js "!!$FOCUSED.querySelector('button[aria-label=Send]:not(:disabled)')" 10 || true
      click_el "return $FOCUSED.querySelector('button[aria-label=Send]');" || true
      if wait_jsf "const p = $PANES; return p.length === 2 && txt(p[0]).includes('panes: left') && txt(p[1]).includes('panes: right') && p[1].dataset.pane === 'focused' && location.pathname !== '$first' && location.pathname.includes('/t/');" 30; then
        second="$(js 'location.pathname')"
        record split PASS "$(panes_text)"
      else
        record split FAIL "$(panes_text)"
      fi
    else
      record split FAIL "no first session"
    fi
    shot 02-two
  fi

  # 2. Each pane scrolls inside its own height.
  if need split bounded; then
    if wait_jsf 'const c = all("[data-chat-column]"); return c.length === 2 && c.every((e) => e.clientHeight > 200 && e.clientHeight < innerHeight);' 10; then
      record bounded PASS "chat columns: $(jsf 'return all("[data-chat-column]").map((e) => e.clientHeight).join(", ");') px high"
    else
      record bounded FAIL "chat columns: $(jsf 'return all("[data-chat-column]").map((e) => e.clientHeight).join(", ");') px high"
    fi
  fi

  # 3. Ctrl-a h moves to the left pane, and the URL with it; the message goes only there.
  if need split move; then
    pane_key h
    if wait_js "location.pathname === '$first' && $PANES[0].dataset.pane === 'focused' && $PANES[0].contains(document.activeElement)" 10; then
      ab keyboard type "only on the left" >/dev/null
      click_el "return $FOCUSED.querySelector('button[aria-label=Send]:not(:disabled)');" || true
      if wait_jsf "const p = $PANES; return txt(p[0]).includes('only on the left') && !txt(p[1]).includes('only on the left');" 20; then
        record move PASS "the left pane took the keys and the message"
      else
        record move FAIL "$(panes_text)"
      fi
    else
      record move FAIL "at $(js 'location.pathname'): $(panes_text)"
    fi
    shot 03-moved
  fi

  # 4. Ctrl-a z shows one pane, and again shows both.
  if need move zoom; then
    pane_key z
    if wait_js "$PANES.length === 1 && $FOCUSED.getBoundingClientRect().width > 1000" 10; then
      shot 04-zoomed
      pane_key z
      if wait_js "$PANES.length === 2" 10; then
        record zoom PASS "zoomed to one pane and back"
      else
        record zoom FAIL "after the second z: $(panes_text)"
      fi
    else
      record zoom FAIL "after z: $(panes_text)"
    fi
  fi

  # 5. A reload brings back the same panes and focus.
  if need move reload; then
    ab reload >/dev/null
    if wait_jsf "const p = $PANES; return p.length === 2 && txt(p[0]).includes('panes: left') && txt(p[1]).includes('panes: right') && p[0].dataset.pane === 'focused';" 20; then
      record reload PASS "both panes came back, the left one focused"
    else
      record reload FAIL "$(panes_text)"
    fi
    shot 05-reloaded
  fi

  # 6. A phone shows one pane and no pane buttons; the list switches it (PA-7).
  if need reload phone; then
    ab set viewport 390 844 >/dev/null
    if wait_js "$PANES.length === 1 && document.documentElement.scrollWidth <= innerWidth" 10 &&
      [[ "$(jsf 'return all("[aria-label=\"Pane actions\"], [aria-label=\"Close pane\"], [aria-label^=Split]").some((b) => b.checkVisibility());')" == false ]]; then
      # The list remounts at this width and draws nothing for its first frames.
      sleep 1
      if ! wait_js "$ROW_ON_SCREEN" 5; then
        record phone-rows FAIL "no message on screen after the switch to phone width: $(rows_text)"
      else
        record phone-rows PASS "the messages stay on screen at phone width"
      fi
      shot 06-phone
      ab open "$ORIGIN$second" >/dev/null
      if wait_jsf "const p = $PANES; return p.length === 1 && txt(p[0]).includes('panes: right');" 20; then
        sleep 1
        record phone PASS "one pane at a time, without pane buttons"
      else
        record phone FAIL "after opening the other session: $(panes_text)"
      fi
    else
      record phone FAIL "page is $(js 'document.documentElement.scrollWidth') px wide: $(panes_text)"
    fi
    shot 07-phone-other
    ab set viewport 1440 900 >/dev/null
  fi

  # 7. Ctrl-a x closes the pane; its session stays in the list.
  if need reload close; then
    wait_js "$PANES.length === 2" 10 || true
    click_el "return $FOCUSED.querySelector('textarea[aria-label=\"Message text\"]');" || true
    pane_key x
    if wait_js "$PANES.length === 1 && location.pathname === '$first'" 10 &&
      [[ "$(js "!!document.querySelector('a[href=\"$second\"]')")" == true ]]; then
      record close PASS "the pane closed and its session is still listed"
    else
      record close FAIL "at $(js 'location.pathname'): $(panes_text)"
    fi
    shot 08-closed
  fi
  ab set viewport 1280 900 >/dev/null
}
