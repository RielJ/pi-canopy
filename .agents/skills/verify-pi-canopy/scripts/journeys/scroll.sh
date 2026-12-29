# shellcheck shell=bash
# scroll: the reader's wheel moves a transcript up and it stays there: in a finished session, just
# after opening it, with a card in place of the composer, while a reply streams, and in one of two
# panes; it still opens at its end and follows output there. Then a finger scrolls a long session
# list on a phone. Sourced by journey.sh. The scripted replies are in
# packages/host/src/features/testing/scripted-scroll.ts, the session with many agents in
# scripted-tree.ts.

# Shared page code. `box` is what scrolls: the focused pane's chat column. `gap` is how far it is
# from its end; it does not change when rows above the view get their real height.
SCROLLLIB='
const box = () => (document.querySelector("[data-pane=focused]") ?? document).querySelector("[data-chat-column]");
const gap = () => { const b = box(); return Math.round(b.scrollHeight - b.clientHeight - b.scrollTop); };
const viewed = () => {
  const b = box().getBoundingClientRect();
  const y = b.top + b.height / 3;
  return all("[data-row-index]", box()).find((r) => { const c = r.getBoundingClientRect(); return c.top <= y && c.bottom > y; });
};
'

# record_scrolls: from now on, log each write to the scroll position (who, from, to) and each frame
# in which the view moved.
record_scrolls() {
  jsf "$SCROLLLIB
const b = box();
window.__scrolls = { t0: performance.now(), writes: [], frames: [], wheels: 0 };
if (b.__logged) return true;
b.__logged = true;
const log = (kind, run) => {
  const from = Math.round(b.scrollTop);
  run();
  const to = Math.round(b.scrollTop);
  if (from !== to) window.__scrolls.writes.push([Math.round(performance.now() - window.__scrolls.t0), kind, from, to, gap()]);
};
const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
Object.defineProperty(b, 'scrollTop', { configurable: true, get() { return own.get.call(this); }, set(v) { log('scrollTop=', () => own.set.call(this, v)); } });
for (const name of ['scrollTo', 'scrollBy']) {
  // The app may have put its own on the element (row-growth.ts): log around that one.
  const real = b[name];
  b[name] = function (...args) { log(name, () => real.apply(this, args)); };
}
b.addEventListener('wheel', () => { window.__scrolls.wheels += 1; }, { passive: true });
let last = -1;
const frame = () => {
  if (!b.isConnected) return;
  const top = Math.round(b.scrollTop);
  if (top !== last) window.__scrolls.frames.push([Math.round(performance.now() - window.__scrolls.t0), top, gap()]);
  last = top;
  requestAnimationFrame(frame);
};
frame();
return true;" >/dev/null
}

scroll_gap() { jsf "$SCROLLLIB return gap();"; }

# wheel DELTA COUNT: COUNT real wheel events of DELTA px over the transcript (wheel.ts).
wheel() {
  local at cdp
  cdp="$(ab get cdp-url)"
  at="$(jsf "$SCROLLLIB const r = box().getBoundingClientRect(); return Math.round(r.left + r.width / 2) + ' ' + Math.round(r.top + r.height / 3);")"
  # shellcheck disable=SC2086
  with_timeout 30 bun "$HERE/wheel.ts" "$cdp" "$ORIGIN" $at "$1" "$2"
}

# How often the view went back down after the reader's first move up. In a session whose rows are
# measured already, text moves under the reader each time.
JUMPS_BACK='const f = window.__scrolls.frames; const up = f.findIndex((x, i) => i > 0 && x[1] < f[i - 1][1]); return up < 0 ? 0 : f.filter((x, i) => i > up && x[1] > f[i - 1][1]).length;'

# scrolls_up STEP PX COUNT [steady]: records STEP. The wheel moves the view up by most of
# PX * COUNT, and then the row being read stays where it is for 1.5 s. `steady`: the view also never
# goes back down on the way (a reply that grows below the reader must not move the text).
scrolls_up() {
  local step="$1" want=$(($2 * $3 * 8 / 10)) before after detail wheels jumps
  record_scrolls
  before="$(scroll_gap)"
  wheel "-$2" "$3"
  sleep 0.5
  after="$(jsf "$SCROLLLIB
const row = viewed();
if (!row) return 'no row in view';
const key = row.dataset.rowKey;
const y = row.getBoundingClientRect().top;
return new Promise((done) => setTimeout(() => {
  const now = all('[data-row-key]', box()).find((r) => r.dataset.rowKey === key);
  done(gap() + ' ' + (now ? Math.round(Math.abs(now.getBoundingClientRect().top - y)) : 9999));
}, 1500));")"
  jsf 'return window.__scrolls;' >"$J_DIR/$step.json"
  detail="$3 wheel steps of $2 px: from $before to ${after% *} px above the end, then the row moved ${after#* } px; pulled down: $(jsf 'return window.__scrolls.writes.filter((w) => w[3] > w[2]).length + "x, first " + JSON.stringify(window.__scrolls.writes.filter((w) => w[3] > w[2]).slice(0, 3));')"
  wheels="$(js 'window.__scrolls.wheels')"
  jumps="$(jsf "$JUMPS_BACK")"
  detail="$detail; jumped back: ${jumps}x"
  if [[ ! "$wheels" =~ ^[1-9][0-9]*$ ]]; then
    record "$step" FAIL "no wheel event reached the transcript: a fault of the journey, not the app"
  elif [[ "$after" =~ ^[0-9]+\ [0-9]+$ ]] && ((${after% *} - before >= want && ${after#* } <= 2)) &&
    [[ "${4:-}" != steady || "$jumps" == 0 ]]; then
    record "$step" PASS "$detail"
  else
    record "$step" FAIL "$detail"
  fi
}

# to_end: wheel down until the view is at its end. Then wait: the browser can still be playing the
# wheel's own motion down, which undoes the next small steps up.
to_end() {
  local _
  for _ in $(seq 1 30); do
    (($(scroll_gap) <= 2)) && sleep 1.5 && return 0
    wheel 3000 5
    sleep 0.3
  done
  return 1
}

# opens_at_end STEP: records STEP: the view settles at its end.
opens_at_end() {
  if wait_jsf "$SCROLLLIB return !!box() && box().scrollHeight > box().clientHeight + 500 && gap() <= 2;" 10 &&
    sleep 1 && (($(scroll_gap) <= 2)); then
    record "$1" PASS "$(scroll_gap) px from the end"
  else
    record "$1" FAIL "$(scroll_gap) px from the end"
  fi
}

# send_message TEXT: send it, without waiting for the reply.
send_message() {
  ab find label "Message text" fill "$1" >/dev/null && ab find role button click --name "Send" >/dev/null
}

# On a phone the window scrolls, and hidden chats stay in the page: read the shown one only.
PHONELIB='
const shown = () => all("[data-chat-pane]").find((e) => e.checkVisibility());
const phoneGap = () => { const d = document.documentElement; return Math.round(d.scrollHeight - innerHeight - scrollY); };
const readRow = () => all("[data-row-key]", shown()).find((r) => { const c = r.getBoundingClientRect(); return c.top <= 280 && c.bottom > 280; });
const lastLine = () => Math.max(0, ...[...(shown()?.textContent ?? "").matchAll(/line (\d+)/g)].map((m) => Number(m[1])));
'

# The session list. On a phone the window scrolls it, under the sticky app header.
LISTLIB='
const list = () => document.querySelector("nav[aria-label=Sessions]");
const rows = () => all("a[href*=\"/t/\"]", list());
const agentRow = () => rows().find((a) => txt(a).includes("Agent 2"));
const inner = () => list().lastElementChild;
'

# swipe X Y PX COUNT: one finger goes down at X,Y and moves up PX, COUNT times.
swipe() {
  with_timeout 30 bun "$HERE/wheel.ts" "$(ab get cdp-url)" "$ORIGIN" "$1" "$2" "$3" "$4" touch
}

# swipes_page STEP ELEMENT: records STEP: a finger that goes down on ELEMENT (page code) and moves
# up 300 px scrolls the page.
swipes_page() {
  local at after
  js 'scrollTo(0, 0)' >/dev/null
  sleep 0.3
  at="$(jsf "$LISTLIB const r = ($2)?.getBoundingClientRect(); return r ? Math.round(r.left + r.width / 2) + ' ' + Math.round(r.top + r.height / 2) : 'none';")"
  # shellcheck disable=SC2086
  [[ "$at" == none ]] || swipe $at 20 15 || true
  sleep 0.5
  after="$(js 'Math.round(scrollY)')"
  if [[ "$after" =~ ^[0-9]+$ ]] && ((after >= 200)); then
    record "$1" PASS "a 300 px swipe from $at moved the page $after px"
  else
    record "$1" FAIL "a 300 px swipe from $at moved the page $after px"
  fi
}

# session_list: a session with 44 agents in the list. On a phone a finger scrolls the page from any
# row to the last one; from 1024 px the list scrolls in its own column.
session_list() {
  local root end at _
  if ! { start_chat "scroll: many agents" && approve_split; }; then
    record list-setup FAIL "no session with agents: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    return
  fi
  root="$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
  ab set viewport 390 844 >/dev/null
  ab open "$ORIGIN/p/$PROJECT_ID/terminal" >/dev/null
  wait_jsf "$LISTLIB return !!list() && rows().length > 0;" 15 || true
  click_el "$LISTLIB return rows().find((a) => a.pathname.includes('/r/$root/'))?.closest('li').querySelector('button[aria-expanded=false]');" || true
  if wait_jsf "$LISTLIB return rows().filter((a) => a.pathname.includes('/r/$root/')).length >= 45;" 60; then
    record list-setup PASS "$(jsf "$LISTLIB return rows().length + ' rows, page ' + document.documentElement.scrollHeight + ' px tall';")"
  else
    record list-setup FAIL "$(jsf "$LISTLIB return rows().length + ' rows: ' + txt(list()).slice(0, 300);" 2>/dev/null)"
    return
  fi
  swipes_page list-swipe-header 'list().firstElementChild'
  swipes_page list-swipe-row 'rows()[0]'
  swipes_page list-swipe-agent 'agentRow()'
  shot 08-list-swiped
  for _ in $(seq 1 12); do swipe 150 700 30 18 || true; done
  sleep 0.5
  end="$(jsf "$LISTLIB return Math.round(innerHeight - rows().at(-1).getBoundingClientRect().bottom) + ' ' + Math.round(document.querySelector('header').getBoundingClientRect().top);")"
  shot 09-list-end
  if [[ "$end" =~ ^[0-9]+\ 0$ ]]; then
    record list-reaches-end PASS "the last row ends ${end% *} px above the bottom; the app header is at the top"
  else
    record list-reaches-end FAIL "last row to the bottom, app header's top: $end px"
  fi

  # The tree page lists the same agents; on a phone that list is its default view.
  ab open "$ORIGIN/p/$PROJECT_ID/r/$root" >/dev/null
  wait_jsf 'return all("ul[aria-label=Threads] a").length >= 45;' 30 || true
  swipes_page list-swipe-tree 'all("ul[aria-label=Threads] a").find((a) => txt(a).includes("Agent 2"))'
  shot 10-list-tree
  ab open "$ORIGIN/p/$PROJECT_ID/terminal" >/dev/null

  ab set viewport 1280 900 >/dev/null
  wait_jsf "$LISTLIB return !!list() && rows().length > 0;" 15 || true
  click_el "$LISTLIB return rows().find((a) => a.pathname.includes('/r/$root/'))?.closest('li').querySelector('button[aria-expanded=false]');" || true
  wait_jsf "$LISTLIB return inner().scrollHeight > inner().clientHeight + 300;" 10 || true
  js 'scrollTo(0, 0)' >/dev/null
  at="$(jsf "$LISTLIB const r = inner().getBoundingClientRect(); return Math.round(r.left + 100) + ' ' + Math.round(r.top + 200);")"
  # shellcheck disable=SC2086
  with_timeout 30 bun "$HERE/wheel.ts" "$(ab get cdp-url)" "$ORIGIN" $at 40 10 || true
  sleep 0.7
  end="$(jsf "$LISTLIB return Math.round(inner().scrollTop) + ' ' + Math.round(scrollY);")"
  shot 11-list-desktop
  if [[ "$end" =~ ^[0-9]+\ 0$ ]] && ((${end% *} >= 200)); then
    record list-desktop PASS "the list scrolled ${end% *} px in its column; the page stayed"
  else
    record list-desktop FAIL "list, page scrolled: $end px"
  fi
}

# phone_returns LONG OTHER: on a phone, by the links a reader taps (journeys/session.sh). Records
# phone-keeps-place: scrolled up in LONG, then OTHER, then LONG again: the same row at the same
# height. Records phone-follows-hidden: a new chat, left at its end while its reply grows, is at its
# end again on return, with the lines that came while it was hidden.
phone_returns() {
  local place row now cdp left back growing
  ab set viewport 390 844 >/dev/null
  ab open "$ORIGIN$2" >/dev/null
  wait_jsf "$PHONELIB return !!shown();" 15 || true
  if ! { to_session_list && open_row "$1"; }; then
    record phone-keeps-place FAIL "cannot reach the long chat: a fault of the journey"
    ab set viewport 1440 900 >/dev/null
    return
  fi
  sleep 1
  cdp="$(ab get cdp-url)"
  with_timeout 30 bun "$HERE/wheel.ts" "$cdp" "$ORIGIN" 195 400 -120 15 || true
  sleep 1.5
  place="$(jsf "$PHONELIB const r = readRow(); return r ? r.dataset.rowKey + ' ' + Math.round(r.getBoundingClientRect().top) + ' ' + phoneGap() : 'none';")"
  shot 05-phone-up
  # Where the page stood when the tap on Sessions landed: a tap that scrolls is the journey's fault.
  jsf "$PHONELIB window.__left = null; addEventListener('click', () => { window.__left ??= phoneGap(); }, { capture: true, once: true }); return true;" >/dev/null
  to_session_list && open_row "$2" && sleep 1 && to_session_list && open_row "$1" || true
  sleep 1.5
  row="$(json "${place%% *}")"
  now="$(jsf "$PHONELIB const r = all('[data-row-key]', shown()).find((e) => e.dataset.rowKey === $row); return r ? String(Math.round(r.getBoundingClientRect().top)) : 'gone';")"
  shot 06-phone-back
  left="$(cut -d' ' -f2 <<<"$place")"
  if [[ "$now" =~ ^-?[0-9]+$ && "$left" =~ ^-?[0-9]+$ ]] && ((${place##* } > 500 && now - left <= 2 && left - now <= 2)); then
    record phone-keeps-place PASS "${place##* } px above the end; the row being read was at $left px, now $now px"
  else
    record phone-keeps-place FAIL "left (row, top, px above the end): $place; px above the end at the tap: $(js 'window.__left'); now at: $now"
  fi

  # Enough lines to be longer than the screen before leaving.
  if ! start_chat "scroll: slow reply" || ! wait_jsf "$PHONELIB return lastLine() >= 40;" 40; then
    record phone-follows-hidden FAIL "no reply to follow"
  else
    growing="$(js 'location.pathname')"
    left="$(jsf "$PHONELIB return lastLine() + ' ' + phoneGap();")"
    to_session_list && open_row "$2" && sleep 5 && to_session_list && open_row "$growing" || true
    sleep 1.5
    back="$(jsf "$PHONELIB return lastLine() + ' ' + phoneGap();")"
    shot 07-phone-followed
    if [[ "$left" =~ ^[0-9]+\ -?[0-9]+$ && "$back" =~ ^[0-9]+\ -?[0-9]+$ ]] &&
      ((${back% *} > ${left% *} + 10 && ${back#* } <= 40)); then
      record phone-follows-hidden PASS "left at line ${left% *}, back at line ${back% *}, ${back#* } px from the end"
    else
      record phone-follows-hidden FAIL "left (line, px from the end): $left; back: $back"
    fi
  fi
  ab set viewport 1440 900 >/dev/null
}

LONG_ENDS='return conversation().includes("The long history ends here.") && !document.querySelector("[aria-busy=true]");'

journey_scroll() {
  local url=""
  ensure_paired
  ensure_project
  ab set viewport 1440 900 >/dev/null

  if need add-project history; then
    if start_chat "scroll: long history" && wait_jsf "$LONG_ENDS" 60; then
      url="$(js 'location.href')"
      record history PASS "a long session at $url"
    else
      record history FAIL "$(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
  fi

  # 1. A finished session.
  if need history opens-at-end; then
    ab open "$url" >/dev/null
    opens_at_end opens-at-end
    scrolls_up finished 120 10
    shot 01-finished
    to_end
    scrolls_up finished-slow 3 80
  fi

  # 2. Just after opening, while the list still measures its rows.
  if need history opening; then
    ab open "$url" >/dev/null
    wait_jsf "$SCROLLLIB return !!box() && !!viewed();" 10 || true
    scrolls_up opening 120 10
  fi

  # 3. A card in place of the composer.
  if need history card; then
    ab open "$url" >/dev/null
    opens_at_end card-opens
    send_message "confirm it"
    if wait_js '!!document.querySelector("[data-role=card-stepper]")' 30; then
      sleep 1
      if (($(scroll_gap) <= 2)); then
        record card-follows PASS "the view is at its end with the card open"
      else
        record card-follows FAIL "$(scroll_gap) px from the end"
      fi
      scrolls_up card-slow 3 80
      shot 02-card
      to_end
      scrolls_up card 40 30
      click_el 'return all("[data-role=card-stepper] button").find((b) => txt(b) === "Yes");' || true
      wait_jsf 'return conversation().includes("Confirmed.") || !document.querySelector("[data-role=card-stepper]");' 20 || true
    else
      record card FAIL "no card"
    fi
  fi

  # 4. On a phone: away to another chat and back. Before the reply below grows in the long session.
  if need history phone; then
    if new_chat "the other chat"; then
      phone_returns "$(jsf "return new URL($(json "$url")).pathname;")" "$(js 'location.pathname')"
    else
      record phone FAIL "no second chat"
    fi
  fi

  # 5. A reply that grows a line about every 150 ms.
  if need history streaming; then
    ab open "$url" >/dev/null
    opens_at_end streaming-opens
    send_message "scroll: slow reply"
    if wait_jsf 'return flat().includes("line 12");' 30; then
      if (($(scroll_gap) <= 40)); then
        record follows PASS "$(scroll_gap) px from the end while the reply grows"
      else
        record follows FAIL "$(scroll_gap) px from the end while the reply grows"
      fi
      scrolls_up streaming-slow 3 80 steady
      shot 03-streaming
      to_end
      sleep 2
      if (($(scroll_gap) <= 40)); then
        record follows-again PASS "back at the end, $(scroll_gap) px from it 2 s later"
      else
        record follows-again FAIL "$(scroll_gap) px from the end 2 s after coming back to it"
      fi
      scrolls_up streaming 120 10
      to_end
      # Less than the 32 px that count as "at the end".
      scrolls_up streaming-nudge 4 5 steady
    else
      record streaming FAIL "$(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
  fi

  # 6. Two panes: the new one takes the focus, so go back to the long one.
  if need history panes; then
    click_el 'return all("button").find((b) => (b.getAttribute("aria-label") ?? "").startsWith("Split"));' || true
    if wait_js "$PANES.length === 2" 10; then
      pane_key h
      wait_js "$PANES[0].dataset.pane === 'focused'" 10 || true
      to_end
      scrolls_up panes-slow 3 80 steady
      to_end
      scrolls_up panes 120 10
      shot 04-panes
    else
      record panes FAIL "$(panes_text)"
    fi
  fi

  # 7. The session list, with many agents in one session. In a new browser: after this many steps
  # the old one can have stopped drawing (browser_draws), and then no swipe moves anything.
  if need add-project list-setup; then
    close_browsers "$BROWSER_SESSION" || true
    ensure_paired
    session_list
  fi
  ab set viewport 1280 900 >/dev/null
}
