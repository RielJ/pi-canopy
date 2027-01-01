#!/usr/bin/env bash
# Named end-to-end journeys through the real pi-canopy web app (agent-browser, `just start-faux`).
#
#   journey.sh --list                     print the journey names
#   journey.sh [RUN_DIR] [JOURNEY...]     run journeys; no JOURNEY means `core`
#
# Journeys:
#   core         pair, Home refuses a plain folder and adds a temp git repo, New chat
#                starts a chat with its first message, send and watch it stream, the outline
#                (desktop and phone), paste and pick images, the chat list, and a used pair link
#   fork         W10.4: Fork conversation dialog, Manual draft, Split with AI, side quest, open a
#                branch from the fork card
#   lineage      W10.1/W10.2: breadcrumbs, Lineage & dependencies (path, siblings, waits on),
#                unlink and link a dependency of a proposed child, a refused cycle, move a proposed
#                child, drop one and move the next up, complete a fork,
#                pull its summary into its sibling,
#                open in graph
#   file-viewer  W10.7: a path in a reply is a link, the viewer shows the file with the selected
#                lines, Escape closes it and returns focus, a missing file, the phone sheet
#   pair-dialog  ⋯ → Pair a device: the loopback warning, the QR code, a fresh link per open, the
#                minted link pairs a new browser, the dialog fits a 375px phone
#   terminal     Terminals on a real pi host (scripted model): a new session, a confirm card, the
#                model, reload, a session pi saved in a terminal, phone (journeys/terminal.sh)
#   decisions    decision mode on a chat: the stepper in place of the composer, the marker, Write
#                instead and Review, the receipt, phone (journeys/decisions.sh)
#   bg-run       a background run on a pi chat: the run card and status line, the graph badge,
#                the peek (transcript, prompt), Compare, the settled card, phone (journeys/bg-run.sh)
#   pi-tree      a whole pi tree: children on the graph, a guard approval on a child, a Discuss
#                child moving into its worktree, the HEAD's report, its Changes by node, a fork,
#                a review comment sent to its node (journeys/pi-tree.sh)
#   hand-over    an agent waits for one thing from another, both sides name it, and it starts once
#                that is handed over, phone (journeys/hand-over.sh)
#   graft        a Build HEAD's tree: Approve in its Changes, then Graft into main from the same
#                header (journeys/graft.sh)
#   split        the Ready to build card of a split: rename an agent, commit the uncommitted file,
#                start (journeys/split.sh)
#   locate       a project whose folder moved is located from Home, and an old session answers
#                (journeys/locate.sh)
#   always-allow a read outside the worktree asks once, then its folder is allowed
#                (journeys/always-allow.sh)
#   separate     a session starts two sessions: the strip, a task linked to one, that one merged
#                and its task done, the other closed, then Close this session (journeys/separate.sh)
#   panes        two sessions side by side: split, move, zoom, reload, phone, close
#                (journeys/panes.sh)
#   shell        a terminal beside a session: first key, a loop that outlives a server restart,
#                phone, close (journeys/shell.sh)
#   pin          signing in at 127.0.0.1 with a PIN while publicUrl is https: a wrong PIN, the right
#                one, reload, phone (journeys/pin.sh)
#   setup        first-time project setup: every step, the same values in Settings, and a new
#                worktree with its file copied and its install run (journeys/setup.sh)
#   restart      the server restarts and crashes: a running turn goes on in the open page, and an
#                approval still waits (journeys/restart.sh)
#   session      a main session's slash commands: the list, an extension command that asks on a
#                card, /compact and /model (journeys/session.sh)
#   scroll       the mouse wheel moves a transcript up and it stays there: finished, opening, a card
#                open, streaming, two panes; it opens at and follows its end (journeys/scroll.sh)
#   files        an open Files tab and diff follow edits made outside a turn (journeys/files.sh)
#   retry        a failed turn goes on after Retry (journeys/retry.sh)
#
# Every journey works in one project: the scratch repo, added on first run through Home.
# A RUN_DIR whose instance already has other projects but not the scratch repo fails add-project.
#
# RUN_DIR (from `driver.sh launch`, checked with `driver.sh doctor`) drives that instance and
# leaves it running. Without RUN_DIR the script launches its own instance, runs doctor, and cleans
# up at exit (KEEP_RUN=1 keeps it).
#
# Output: one line per step, `PASS|FAIL|SKIP  <journey>/<step>: <detail>`. Each journey writes
# RUN_DIR/<journey>/results.tsv (step, result, detail) and its screenshots RUN_DIR/<journey>/NN-*.png;
# RUN_DIR/summary.tsv collects every row. SKIP means the UI for the step is not in this build;
# it is never a pass. A step whose earlier step failed is a FAIL. Never stops at the first failure.
# Exit: 0 no FAIL, 1 a step failed, 2 usage error (unknown journey, bad RUN_DIR).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRIVER="$HERE/driver.sh"
# with_timeout, ab (agent-browser with a time limit), ab_shot, load. Sourcing has no side effects.
# shellcheck source=driver.sh
source "$DRIVER"

JOURNEYS="core fork lineage file-viewer pair-dialog terminal decisions bg-run pi-tree graft split separate panes shell pin setup restart session locate always-allow scroll files retry hand-over"
# Journeys in their own files define journey_<name> the same way.
# shellcheck source=journeys/terminal.sh
source "$HERE/journeys/terminal.sh"
# shellcheck source=journeys/decisions.sh
source "$HERE/journeys/decisions.sh"
# shellcheck source=journeys/bg-run.sh
source "$HERE/journeys/bg-run.sh"
# shellcheck source=journeys/pi-tree.sh
source "$HERE/journeys/pi-tree.sh"
# shellcheck source=journeys/graft.sh
source "$HERE/journeys/graft.sh"
# shellcheck source=journeys/setup.sh
source "$HERE/journeys/setup.sh"
# shellcheck source=journeys/restart.sh
source "$HERE/journeys/restart.sh"
# shellcheck source=journeys/session.sh
source "$HERE/journeys/session.sh"
# shellcheck source=journeys/split.sh
source "$HERE/journeys/split.sh"
# shellcheck source=journeys/separate.sh
source "$HERE/journeys/separate.sh"
# shellcheck source=journeys/panes.sh
source "$HERE/journeys/panes.sh"
# shellcheck source=journeys/shell.sh
source "$HERE/journeys/shell.sh"
# shellcheck source=journeys/pin.sh
source "$HERE/journeys/pin.sh"
# shellcheck source=journeys/locate.sh
source "$HERE/journeys/locate.sh"
# shellcheck source=journeys/always-allow.sh
source "$HERE/journeys/always-allow.sh"
# shellcheck source=journeys/scroll.sh
source "$HERE/journeys/scroll.sh"
# shellcheck source=journeys/files.sh
source "$HERE/journeys/files.sh"
# shellcheck source=journeys/retry.sh
source "$HERE/journeys/retry.sh"
# shellcheck source=journeys/hand-over.sh
source "$HERE/journeys/hand-over.sh"

usage() {
  echo "usage: journey.sh --list | journey.sh [RUN_DIR] [JOURNEY...]   (journeys: $JOURNEYS)" >&2
  exit 2
}

# ---------------------------------------------------------------------------------------------
# Arguments.

RUN=""
NAMES=""
case "${1:-}" in
  --list)
    echo "$JOURNEYS"
    exit 0
    ;;
  -h | --help) usage ;;
esac
if [[ $# -gt 0 && ("$1" == */* || -d "$1") ]]; then
  RUN="${1%/}"
  shift
  [[ -f "$RUN/state.env" ]] || {
    echo "journey.sh: $RUN has no state.env; pass a RUN_DIR from 'driver.sh launch'" >&2
    exit 2
  }
  # The browser daemon saves screenshots, and it resolves a relative path against its own folder.
  RUN="$(cd "$RUN" && pwd)"
fi
for name in "$@"; do
  case " $JOURNEYS " in
    *" $name "*) ;;
    *)
      echo "journey.sh: unknown journey '$name'. Available: $JOURNEYS" >&2
      exit 2
      ;;
  esac
  case " $NAMES " in *" $name "*) ;; *) NAMES="$NAMES $name" ;; esac
done
[[ -n "$NAMES" ]] || NAMES=" core"
# core proves pairing with the one-time link, so it runs first when asked for.
case "$NAMES " in
  *" core "*) NAMES="core$(echo "$NAMES " | sed 's/ core / /')" ;;
esac
NAMES="$(echo $NAMES)"

# ---------------------------------------------------------------------------------------------
# The instance: given, or launched here and cleaned up at exit.

OWN_RUN=0
finish_own_run() {
  ((OWN_RUN)) || return 0
  if [[ "${KEEP_RUN:-0}" == 1 ]]; then
    echo "journey: KEEP_RUN=1, instance left running; clean up with: $DRIVER cleanup $RUN"
  else
    "$DRIVER" cleanup "$RUN" || true
  fi
}
if [[ -z "$RUN" ]]; then
  # On failure, launch stops its own server and prints the log path itself.
  RUN="$("$DRIVER" launch)" || {
    echo "journey: driver.sh launch failed" >&2
    exit 1
  }
  OWN_RUN=1
  trap finish_own_run EXIT
  trap 'exit 130' INT TERM
  echo "journey: launched $RUN"
  if ! "$DRIVER" doctor "$RUN"; then
    echo "journey: doctor failed; not driving this instance" >&2
    exit 1
  fi
fi
load "$RUN"
SUMMARY="$RUN/summary.tsv"
[[ -f "$SUMMARY" ]] || printf 'journey\tstep\tresult\tdetail\n' >"$SUMMARY"
FAILED=0

# ---------------------------------------------------------------------------------------------
# Results.

J=""
J_DIR=""
J_PASS=0
J_FAIL=0
J_SKIP=0
TOTALS=""

begin_journey() {
  J="$1"
  J_DIR="$RUN/$J"
  mkdir -p "$J_DIR"
  printf 'step\tresult\tdetail\n' >"$J_DIR/results.tsv"
  J_PASS=0 J_FAIL=0 J_SKIP=0
  echo
  echo "== journey $J"
  # A new browser per journey: one whose screenshots hang must not fail the journeys after it.
  close_browsers "$BROWSER_SESSION" || true
  ab set viewport 1280 900 >/dev/null 2>&1 || true
}

# browser_draws: false when the test browser stopped drawing frames, which happens now and then after
# many screenshots. A page in it never lays out its list, so later steps fail through no fault of
# the app. A healthy page draws about 60 frames a second; a frozen one draws 1.
browser_draws() {
  local frames
  frames="$(js 'new Promise((done) => { let n = 0; const next = () => { n += 1; requestAnimationFrame(next); }; next(); setTimeout(() => done(n), 1000); })' 2>/dev/null)"
  [[ ! "$frames" =~ ^[0-9]+$ ]] || ((frames > 5))
}

end_journey() {
  if ((J_FAIL > 0)) && ! browser_draws; then
    echo "note: the test browser stopped drawing. Close it (agent-browser close, with AGENT_BROWSER_SESSION=$BROWSER_SESSION) and run $J again before you suspect the app."
    TOTALS="$TOTALS
note: $J ran in a test browser that stopped drawing; close it and run again"
  fi
  echo "== journey $J: $J_PASS pass, $J_FAIL fail, $J_SKIP skip ($J_DIR/results.tsv)"
  TOTALS="$TOTALS
journey $J: $J_PASS pass, $J_FAIL fail, $J_SKIP skip"
}

status_var() { local key="ST_${J}_$1"; echo "${key//[^A-Za-z0-9_]/_}"; }

# record STEP PASS|FAIL|SKIP DETAIL
record() {
  local step="$1" result="$2" detail="${3//[$'\t\n']/ }"
  printf '%s\t%s\t%s\n' "$step" "$result" "$detail" >>"$J_DIR/results.tsv"
  printf '%s\t%s\t%s\t%s\n' "$J" "$step" "$result" "$detail" >>"$SUMMARY"
  printf '%-4s  %s/%s: %s\n' "$result" "$J" "$step" "$detail"
  printf -v "$(status_var "$step")" '%s' "$result"
  case "$result" in
    PASS) J_PASS=$((J_PASS + 1)) ;;
    SKIP) J_SKIP=$((J_SKIP + 1)) ;;
    *)
      J_FAIL=$((J_FAIL + 1))
      FAILED=1
      ;;
  esac
}

# need DEP STEP: true when step DEP of this journey passed. Otherwise records STEP: SKIP when DEP
# was skipped (UI absent), else FAIL.
need() {
  local var st
  var="$(status_var "$1")"
  st="${!var:-}"
  [[ "$st" == PASS ]] && return 0
  if [[ "$st" == SKIP ]]; then
    record "$2" SKIP "needs $1, which was skipped"
  else
    record "$2" FAIL "not run: needs $1 (${st:-not run})"
  fi
  return 1
}

# shot NAME: RUN_DIR/<journey>/NAME.png. A screenshot that fails twice is its own FAIL row
# (screenshot-timeout or screenshot-error); the journey goes on.
shot() {
  local err kind=screenshot-error
  err="$(ab_shot "$J_DIR/$1.png" 2>&1 >/dev/null)" && return 0
  [[ "$err" == *"FAIL screenshot-timeout"* ]] && kind=screenshot-timeout
  record "shot-$1" FAIL "$kind: $(printf '%s\n' "$err" | tail -1 | sed -E 's/^FAIL [a-z-]+ [^ ]+: //')"
}

# ---------------------------------------------------------------------------------------------
# Page helpers.

# JSON-decoded result of a page expression.
js() {
  ab eval "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v;try{v=JSON.parse(s)}catch{v=s.trim()}process.stdout.write(typeof v==="string"?v:JSON.stringify(v))})'
}
# Poll a page expression until it returns "true", up to $2 seconds.
wait_js() {
  local deadline=$((SECONDS + $2))
  while ((SECONDS < deadline)); do
    [[ "$(js "$1" 2>/dev/null)" == true ]] && return 0
    sleep 0.25
  done
  return 1
}
# A JSON string literal, to put a shell value into page code.
json() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1"; }

# Shared page code for jsf/wait_jsf/click_el bodies.
JSLIB='
const all = (s, r = document) => [...r.querySelectorAll(s)];
const txt = (e) => (e?.innerText ?? "").trim();
const conversation = () => txt(document.querySelector("section[aria-label=Conversation]"));
// The conversation on one line: every whitespace run (newlines, nbsp) is one space.
const flat = () => conversation().replace(/\s+/g, " ");
// Finished assistant rows that hold the words `text`. The scripted model answers "ok" to any prompt
// that is not a scenario (packages/host/src/features/testing/scripted-extension.ts).
const replies = (text = "ok") =>
  all("section[aria-label=Conversation] [data-role=assistant]:not([aria-busy=true])")
    .filter((r) => ` ${txt(r).replace(/\s+/g, " ")} `.includes(` ${text} `)).length;
const dialog = (title) => all("[role=dialog]").find((d) => txt(d).includes(title));
const branchLink = (title) => all("section[data-fork-group] a").find((a) => txt(a) === title);
const branchRow = (title) => branchLink(title)?.closest("li");
// Panel headings are CSS-uppercased, and innerText follows text-transform: match textContent.
const panelSection = (title) =>
  all("[role=dialog] section").find((s) => (s.querySelector("h3")?.textContent ?? "").startsWith(title));
const crumbs = () => document.querySelector("nav[aria-label=\"Thread path\"]");
// The open thread: the crumbs list ancestors only (W10.1), so its title is the header h1.
// Its ID (`3A`, or `#3` on a node without one) stands before the title.
const openThreadIs = (title) =>
  all("h1").some((h) => txt(h).replace(/^(#\d+\s*|\d+[A-Z]+(\.\d+[A-Z]+)*\s+)/, "") === title);
'
# jsf BODY: run a function body (with JSLIB in scope) and print its JSON-decoded return value.
jsf() { js "(() => { $JSLIB
$1
})()"; }
# wait_jsf BODY SECS: poll until BODY returns true.
wait_jsf() { wait_js "(() => { $JSLIB
$1
})()" "$2"; }
# click_el BODY: BODY returns an element; agent-browser clicks it (real pointer events). 1 if absent.
click_el() {
  local r
  r="$(jsf "all('[data-verify-target]').forEach((e) => e.removeAttribute('data-verify-target'));
const el = (() => { $1 })();
if (!el) return 'missing';
el.setAttribute('data-verify-target', '');
el.scrollIntoView({ block: 'center' });
return 'ok';")"
  [[ "$r" == ok ]] || return 1
  ab click '[data-verify-target]' >/dev/null
}

session_paired() { [[ "$(js 'fetch("/api/chats").then(r => r.status)' 2>/dev/null)" == 200 ]]; }


# After pairing, / is Home. The legacy /chats opens the project's All sessions, or Home when the
# instance has no project yet (FR-P4).
HOME_LABEL="Find a project or a folder"
FOLDER_FIELD="location.pathname === '/' && all('input[role=combobox]').some((i) => i.getAttribute('aria-label') === '$HOME_LABEL' || i.labels?.[0]?.textContent === '$HOME_LABEL')"
LANDED="location.pathname.endsWith('/terminal/all') || ($FOLDER_FIELD)"

# ensure_paired: records `pair`. Reuses the session's cookie when an earlier journey paired it.
ensure_paired() {
  ab open "$ORIGIN/chats" >/dev/null
  if session_paired; then
    record pair PASS "session already paired; GET /api/chats 200"
    return
  fi
  "$DRIVER" pair "$RUN" >/dev/null
  if wait_jsf "return $LANDED;" 15 && session_paired; then
    record pair PASS "paired from a pair link; GET /api/chats 200"
  else
    record pair FAIL "not paired; at $(js 'location.href' 2>/dev/null)"
  fi
}

# The temp git repo every journey's project is: README.md and a 40-line src/verify.ts. One per
# run. It sits in the throwaway HOME, a browse root of the folder browser. Realpath, as the server
# stores project paths ($TMPDIR is under the /var symlink on macOS).
ensure_scratch_repo() {
  [[ -n "${SCRATCH_REPO:-}" && -d "${SCRATCH_REPO:-}/.git" ]] && return 0
  SCRATCH_REPO="$(cd "$(mktemp -d "$SCRATCH_HOME/verify-repo.XXXXXX")" && pwd -P)"
  echo "SCRATCH_REPO='$SCRATCH_REPO'" >>"$RUN/state.env"
  (
    cd "$SCRATCH_REPO" && git init -q -b main &&
      git config user.name verify && git config user.email verify@example.com && echo "# verify" >README.md && mkdir src &&
      for i in $(seq 1 40); do echo "export const line$i = $i;"; done >src/verify.ts &&
      git add -A && git -c user.name=verify -c user.email=verify@example.com commit -qm init
  )
}

# The live project at the scratch repo's path: its id, or empty.
project_id() {
  jsf "return fetch('/api/projects').then((r) => r.json())
  .then(({ projects }) => projects.find((p) => p.path === $(json "$SCRATCH_REPO") && !p.removedAt)?.id ?? '');"
}

# ensure_project: records `add-project` and sets PROJECT_ID. Reuses the scratch repo's project when
# this instance has it, else adds the repo on Home and leaves the setup
# page it opens with Finish later (journeys/setup.sh goes through it).
ensure_project() {
  PROJECT_ID=""
  ensure_scratch_repo
  ab open "$ORIGIN/chats" >/dev/null
  wait_jsf "return $LANDED;" 15 || true
  PROJECT_ID="$(project_id 2>/dev/null)"
  if [[ -n "$PROJECT_ID" ]]; then
    record add-project PASS "project $PROJECT_ID already holds $SCRATCH_REPO"
    return
  fi
  ab open "$ORIGIN/" >/dev/null
  if ! wait_jsf "return $FOLDER_FIELD;" 10; then
    record add-project FAIL "no folder search on Home and no project at $SCRATCH_REPO (use a fresh instance); at $(js 'location.href' 2>/dev/null)"
    return
  fi
  ab find role combobox fill "$SCRATCH_REPO" >/dev/null
  wait_jsf 'return all("button").some((b) => txt(b) === "Add project" && !b.disabled);' 10 || true
  shot add-project
  ab find role button click --name "Add project" >/dev/null
  # Adding opens the project's setup page.
  if wait_jsf 'return /^\/p\/[^/]+\/setup$/.test(location.pathname) && all("button").some((b) => txt(b) === "Finish later");' 15; then
    ab find role button click --name "Finish later" >/dev/null
  fi
  if wait_js '/^\/p\/[^/]+(\/terminal\/all)?$/.test(location.pathname) && !document.querySelector("[role=dialog]")' 15 &&
    PROJECT_ID="$(project_id 2>/dev/null)" && [[ -n "$PROJECT_ID" ]]; then
    record add-project PASS "added $SCRATCH_REPO as project $PROJECT_ID; on $(js 'location.pathname')"
  else
    record add-project FAIL "no project at $SCRATCH_REPO; at $(js 'location.href' 2>/dev/null); page: $(jsf 'return txt(document.body).slice(0, 300);' 2>/dev/null)"
  fi
}

# start_chat MESSAGE [SHOT]: a session in the project from New session, started with MESSAGE. SHOT
# names a screenshot of the filled page. True once the chat page and its composer show; it does not wait for a reply. Use it
# for scripted turns (journeys/decisions.sh, journeys/bg-run.sh), which never echo MESSAGE.
start_chat() {
  [[ -n "${PROJECT_ID:-}" ]] || return 1
  ab open "$ORIGIN/p/$PROJECT_ID/terminal/new" >/dev/null
  wait_js '!!document.querySelector("textarea[aria-label=\"First message\"]")' 15 || return 1
  ab find label "First message" fill "$1" >/dev/null || return 1
  # Send stays disabled until the text is non-empty and the project record has loaded.
  wait_js '!!document.querySelector("button[aria-label=Send]:not(:disabled)")' 10 || return 1
  [[ -z "${2:-}" ]] || shot "$2"
  click_el 'return document.querySelector("button[aria-label=Send]");' || return 1
  # A turn that asks the user at once shows the card stepper where the composer would be.
  wait_js '/^\/p\/[^/]+\/r\//.test(location.pathname) && !!document.querySelector("textarea[aria-label=\"Message text\"], [data-role=card-stepper]")' 15
}

# new_chat MESSAGE [SHOT]: start_chat, then wait until the scripted model has answered "ok", so a
# later send is not queued behind that first run. MESSAGE must not be a scenario.
new_chat() {
  start_chat "$@" || return 1
  wait_jsf "return conversation().includes($(json "$1")) && replies() >= 1;" 30
}

# send_wait TEXT [REPLY] [SECS]: send TEXT; true once one more finished reply holds REPLY ("ok").
send_wait() {
  local before reply
  reply="$(json "${2:-ok}")"
  before="$(jsf "return replies($reply);" 2>/dev/null)"
  [[ "$before" =~ ^[0-9]+$ ]] || before=0
  wait_js '!!document.querySelector("textarea[aria-label=\"Message text\"]")' 10 || return 1
  ab find label "Message text" fill "$1" >/dev/null &&
    ab find role button click --name "Send" >/dev/null || return 1
  wait_jsf "return replies($reply) > $before;" "${3:-30}"
}

# menu_item NAME: pick NAME from the chat header's Thread actions menu. 2 = no such item.
menu_item() {
  wait_js '!!document.querySelector("button[aria-label=\"Thread actions\"]")' 5 || return 2
  ab find role button click --name "Thread actions" >/dev/null || return 1
  if ! wait_jsf "return all('[role=menuitem]').some((e) => txt(e).startsWith($(json "$1")));" 5; then
    ab press Escape >/dev/null
    return 2
  fi
  ab find role menuitem click --name "$1" >/dev/null
}

# manual_draft TITLE: fork the open chat with Manual draft; true once the toast names TITLE. The
# parent's fork card is its own step (fork-card), so a missing card does not hide the later steps.
manual_draft() {
  menu_item "Fork conversation" && wait_jsf 'return !!dialog("Fork conversation");' 5 &&
    ab find label "Focus / split hint (optional)" fill "$1" >/dev/null &&
    ab find role button click --name "Manual draft" >/dev/null &&
    wait_jsf "return document.body.innerText.includes('Forked “' + $(json "$1") + '”');" 15 && close_dialogs
}

# link_waits_on TITLE: in the open Lineage panel, link TITLE as a thread this one waits on.
link_waits_on() {
  local title
  title="$(json "$1")"
  wait_jsf 'return !!panelSection("Waits on");' 10 &&
    ab find role button click --name "Link a thread this waits on…" >/dev/null &&
    ab find placeholder "Search threads in this root…" fill "$1" >/dev/null &&
    wait_jsf "return all('[role=dialog] [cmdk-item]').some((e) => txt(e).startsWith($title));" 10 &&
    click_el "return all('[role=dialog] [cmdk-item]').find((e) => txt(e).startsWith($title));" &&
    wait_jsf "return all('a', panelSection('Waits on')).some((a) => txt(a) === $title);" 10
}

# close_dialogs: Escape until no dialog is open (modal panels hide the page until closed).
close_dialogs() {
  local _
  for _ in 1 2 3; do
    wait_js '!document.querySelector("[role=dialog]")' 1 && return 0
    ab press Escape >/dev/null
  done
  wait_js '!document.querySelector("[role=dialog]")' 3
}

# open_branch TITLE: open TITLE from a fork card on this page, or from the tree's graph when no card
# lists it; true once the chat header's title shows it. The crumbs list ancestors only (W10.1), so the open thread is the h1 below them.
open_branch() {
  local title root
  title="$(json "$1")"
  if ! click_el "return branchLink($title);"; then
    root="$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")"
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root" >/dev/null
    graph_has "$1" || return 1
    ab open "$ORIGIN/p/$PROJECT_ID/r/$root/t/$(node_id "$1")" >/dev/null
  fi
  wait_jsf "return !!crumbs() && openThreadIs($title);" 15
}

# ---------------------------------------------------------------------------------------------
# core: the M1 journey.

journey_core() {
  # 1. Pair from the printed link.
  ab open "$ORIGIN/chats" >/dev/null 2>&1
  if session_paired; then
    record pair SKIP "session already paired by an earlier journey on this run; pairing is proven on a fresh run"
  else
    "$DRIVER" pair "$RUN"
    if wait_jsf "return $LANDED;" 15; then
      local status
      status="$(js 'fetch("/api/chats").then(r => r.status)')"
      [[ "$status" == 200 ]] && record pair PASS "landed on $(js 'location.pathname'); GET /api/chats $status" ||
        record pair FAIL "landed on $(js 'location.pathname') but GET /api/chats $status"
    else
      record pair FAIL "still on $(js 'location.href') after 15 s"
    fi
  fi
  shot 01-paired

  # 1b. Home does not add a plain folder: the path of a chat comes from its project, so this is
  # where a non-repo path can still be typed. Then the scratch repo becomes the project.
  ensure_scratch_repo
  ab open "$ORIGIN/" >/dev/null
  if wait_jsf "return $FOLDER_FIELD;" 10; then
    local plain="$SCRATCH_HOME/verify-not-a-repo"
    # A subfolder: the browser lists folders only, and a folder without one reads as "Empty folder"
    # (offered git init), not as a plain folder.
    mkdir -p "$plain/notes" && echo notes >"$plain/notes/todo.txt"
    plain="$(cd "$plain" && pwd -P)"
    ab find role combobox fill "$plain" >/dev/null
    if wait_jsf 'const names = all("button").map(txt);
return txt(document.body).includes("Not a git repository.") && names.includes("Look inside") && !names.includes("Add project");' 10; then
      record bad-repo-refused PASS "Home says Not a git repository. for $plain and offers Look inside, not Add project"
    else
      record bad-repo-refused FAIL "plain folder not refused: $(jsf 'return txt(document.body).slice(0, 300);' 2>/dev/null)"
    fi
    shot 01b-bad-repo
  else
    record bad-repo-refused FAIL "no folder search on Home; at $(js 'location.href' 2>/dev/null)"
  fi
  ensure_project

  # 2. New session: its first message starts the session.
  if need add-project create-chat; then
    if new_chat "Verify chat" 02-new-session; then
      record create-chat PASS "on $(js 'location.pathname') with the composer; the scripted model answered the first message"
    else
      record create-chat FAIL "no chat with a reply to its first message; at $(js 'location.href')"
    fi
  fi
  shot 03-chat-created

  # 3. Send a message and see the answer arrive live: its first part shows while the second, 3 s
  # later, is not there yet. The scripted model sends one part's text at once, so this proves live
  # updates during a turn, not the growth of one text.
  if need create-chat send-stream; then
    ab find label "Message text" fill "answer in two parts" >/dev/null
    ab find role button click --name "Send" >/dev/null
    if wait_jsf 'return flat().includes("Part one is here.") && !flat().includes("Part two is here.");' 20; then
      shot 04-streaming
      if wait_jsf 'return replies("Part two is here.") === 1 && flat().includes("Part one is here.");' 20; then
        record send-stream PASS "part one showed before part two existed; then part two arrived without a reload"
      else
        record send-stream FAIL "part two never arrived: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
      fi
    else
      record send-stream FAIL "part one never showed on its own: $(jsf 'return flat().slice(-300);' 2>/dev/null)"
    fi
    shot 04-streamed
  fi

  # 4. Outline on desktop: the session list has the left column, so the outline is a sheet. Picking
  # an entry closes the sheet and moves there; opened again, the sheet marks that entry current.
  # "Current" is the section at the top of the transcript, which can only change when the page
  # scrolls: one short exchange fits 1280x900, so this step uses a short viewport.
  local entries='[role=dialog] [data-outline-key]' target
  ab set viewport 1280 360 >/dev/null
  wait_js 'document.documentElement.scrollHeight > innerHeight' 5 || true
  ab find role button click --name "Outline" >/dev/null
  if wait_js "document.querySelectorAll('$entries').length >= 2" 5; then
    target="$(jsf 'const b = all("[role=dialog] [data-outline-key] button").find((x) => x.getAttribute("aria-current") !== "location");
return b ? b.closest("[data-outline-key]").getAttribute("data-outline-key") : "";')"
    if [[ -z "$target" ]]; then
      record outline-desktop FAIL "every outline entry was already current; nothing to move to"
    elif ! click_el "return document.querySelector('[role=dialog] [data-outline-key=\"$target\"] button');"; then
      record outline-desktop FAIL "could not click outline entry $target"
    elif ! wait_js '!document.querySelector("[role=dialog]")' 5; then
      record outline-desktop FAIL "the sheet stayed open after picking entry $target"
    elif ab find role button click --name "Outline" >/dev/null &&
      wait_js "document.querySelector('[role=dialog] [data-outline-key=\"$target\"] button')?.getAttribute('aria-current') === 'location'" 5; then
      record outline-desktop PASS "sheet lists $(js "document.querySelectorAll('$entries').length") entries; entry $target was not current, is current after picking it"
    else
      record outline-desktop FAIL "entry $target is not current after picking it (scrollHeight $(js 'document.documentElement.scrollHeight'), viewport $(js 'innerHeight'))"
    fi
  else
    record outline-desktop FAIL "sheet has $(js "document.querySelectorAll('$entries').length") entries"
  fi
  shot 05-outline-desktop
  ab press Escape >/dev/null
  wait_js '!document.querySelector("[role=dialog]")' 5 || true
  ab set viewport 1280 900 >/dev/null

  # 5. Paste an image over the upload limit into the composer and send it: the web makes it 2000 px
  # wide. After a reload the sent message still shows it, so the server stored it. What the model
  # received is not checked: the scripted models take text only, so pi swaps the image for a
  # placeholder.
  local paste_result
  paste_result="$(js "$(cat "$HERE/paste-image.js")")"
  if wait_js 'document.querySelector("[aria-label=\"Attached images\"] img")?.naturalWidth === 2000' 10; then
    shot 06-image-pasted
    record paste-image PASS "attached 2000 px wide after paste ($paste_result)"
    local sent_image='return all("[data-role=user]").some((r) => txt(r).includes("What is in this image?") && all("img", r).some((i) => i.complete && i.naturalWidth > 0));'
    if send_wait "What is in this image?" && ab open "$(js 'location.href')" >/dev/null && wait_jsf "$sent_image" 15; then
      record image-stored PASS "the sent message shows its image after a reload"
    else
      record image-stored FAIL "no loaded image on the sent message: $(jsf 'return JSON.stringify({ rows: all("[data-role=user]").map((r) => [txt(r), all("img", r).length]), end: flat().slice(-200) });' 2>/dev/null)"
    fi
  else
    shot 06-image-pasted
    record paste-image FAIL "no attachment after paste ($paste_result)"
    record image-stored FAIL "not run: nothing attached"
  fi
  shot 07-image-sent

  # 5b. Pick an image with the file input, then remove it before sending.
  node -e 'require("fs").writeFileSync(process.argv[1], Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"))' "$SCRATCH_REPO.picked.png"
  wait_js '!document.querySelector("textarea[aria-label=\"Message text\"]")?.placeholder.startsWith("Queue")' 15 || true
  ab upload 'input[aria-label="Image files"]' "$SCRATCH_REPO.picked.png" >/dev/null
  if wait_js '!!document.querySelector("[aria-label=\"Attached images\"] img")' 5; then
    local name
    name="$(js 'document.querySelector("[aria-label=\"Attached images\"] img").alt')"
    ab find role button click --name "Remove $name" >/dev/null
    if wait_js '!document.querySelector("[aria-label=\"Attached images\"] img")' 5; then
      record pick-and-remove-image PASS "picked $name attached, then removed"
    else
      record pick-and-remove-image FAIL "picked $name attached but Remove left it"
    fi
  else
    record pick-and-remove-image FAIL "no attachment after picking a file"
  fi
  rm -f "$SCRATCH_REPO.picked.png"

  # 6. Outline on a phone: the sheet opens from the jump bar.
  ab set viewport 390 844 >/dev/null
  sleep 0.5
  ab find role button click --name "Outline" >/dev/null
  if wait_js 'document.querySelectorAll("[role=dialog] [data-outline-key]").length >= 4' 5; then
    record outline-phone PASS "sheet lists $(js 'document.querySelectorAll("[role=dialog] [data-outline-key]").length') entries"
  else
    record outline-phone FAIL "sheet entries: $(js 'document.querySelectorAll("[role=dialog] [data-outline-key]").length')"
  fi
  shot 08-outline-phone
  ab press Escape >/dev/null
  # The sheet is modal: the rest of the page stays aria-hidden until it has closed.
  wait_js '!document.querySelector("[role=dialog]")' 5 || true
  ab set viewport 1280 900 >/dev/null

  # 6b. All sessions shows the new session. Its title is the first message's first line, or the
  # model-written title, which on the faux model echoes that message: match with includes.
  ab find role link click --name "All sessions" >/dev/null
  if wait_js '[...document.querySelectorAll("ul[aria-labelledby=all-sessions-title] li")].some(li => li.innerText.includes("Verify chat"))' 10; then
    record chat-listed PASS "All sessions has it: $(jsf 'return txt(all("ul[aria-labelledby=all-sessions-title] li").find((li) => txt(li).includes("Verify chat"))).replace(/\s+/g, " ");')"
  else
    record chat-listed FAIL "no Verify chat in All sessions"
  fi
  shot 08b-chat-list

  # 7. A used pair link, in a fresh browser session (no cookie), shows the rejection text.
  local used_url
  used_url="$(cat "$RUN/last-used-link")"
  (
    export AGENT_BROWSER_SESSION="$BROWSER_SESSION-used"
    ab open "$used_url" >/dev/null
    deadline=$((SECONDS + 10))
    text=""
    while ((SECONDS < deadline)); do
      text="$(ab eval 'document.querySelector("[role=alert]")?.innerText ?? ""')"
      [[ "$text" == *"already used"* ]] && break
      sleep 0.25
    done
    ab_shot "$J_DIR/09-used-pair-link.png" >/dev/null || true
    ab close >/dev/null 2>&1
    [[ "$text" == *"already used, has expired, or is not a pi-canopy link"* ]]
  ) && record used-pair-link PASS "alert names a used or expired link" ||
    record used-pair-link FAIL "alert text missing; see 09-used-pair-link.png"
}

# ---------------------------------------------------------------------------------------------
# fork: W10.4 Fork conversation (Multi-branch, Manual draft, Split with AI, Side quest).

journey_fork() {
  local rc detail
  ensure_paired
  ensure_project

  # 1. A chat with one reply to fork from.
  if need add-project setup; then
    if new_chat "Fork root" && send_wait "Plan the fork"; then
      FORK_ROOT="$(js 'location.pathname')"
      record setup PASS "chat Fork root at $FORK_ROOT with two scripted replies"
    else
      record setup FAIL "no chat with a reply; at $(js 'location.href' 2>/dev/null)"
    fi
  fi
  shot 01-setup

  # 2. Thread actions -> Fork conversation opens the dialog with both tabs.
  if need setup fork-dialog; then
    menu_item "Fork conversation"
    rc=$?
    if ((rc == 2)); then
      record fork-dialog SKIP "Thread actions has no Fork conversation item"
    elif wait_jsf 'const d = dialog("Fork conversation");
return !!d && ["Multi-branch", "Side quest"].every((t) => all("[role=tab]", d).some((e) => txt(e) === t))
  && all("button", d).some((b) => txt(b) === "Manual draft") && all("button", d).some((b) => txt(b) === "Split with AI");' 5; then
      record fork-dialog PASS "dialog has Multi-branch and Side quest tabs, Manual draft and Split with AI"
    else
      record fork-dialog FAIL "no Fork conversation dialog with both tabs and both buttons"
    fi
  fi
  shot 02-fork-dialog

  # 3. Manual draft with a hint: one branch titled from the hint, then on the parent's fork card.
  if need fork-dialog manual-draft; then
    if ab find label "Focus / split hint (optional)" fill "Verify branch A" >/dev/null &&
      ab find role button click --name "Manual draft" >/dev/null &&
      wait_jsf 'return document.body.innerText.includes("Forked “Verify branch A”");' 15; then
      record manual-draft PASS "toast: Forked “Verify branch A”"
    else
      record manual-draft FAIL "no Forked “Verify branch A” toast"
    fi
    close_dialogs
  fi
  if need manual-draft fork-card; then
    if wait_jsf 'return !!branchLink("Verify branch A");' 15; then
      record fork-card PASS "the parent's fork card lists Verify branch A"
    else
      record fork-card FAIL "the parent chat has no fork card with Verify branch A"
    fi
  fi
  shot 03-manual-draft

  # 4. Split with AI: the small model (packages/core/src/app/scripted-small-model.ts) proposes two
  # drafts, the second waiting on the first. Settings has none picked, so pick it first.
  if need fork-dialog split-with-ai; then
    if [[ "$(js 'fetch("/api/harnesses/pi/small-model", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: crypto.randomUUID(), smallModel: { provider: "scripted-small", id: "tiny" } }) }).then((r) => r.status)' 2>/dev/null)" != 200 ]]; then
      record split-with-ai FAIL "PUT small-model did not answer 200"
    elif menu_item "Fork conversation" && wait_jsf 'return !!dialog("Fork conversation");' 5 &&
      ab find role button click --name "Split with AI" >/dev/null; then
      local splitting=no
      wait_jsf 'return document.body.innerText.includes("Splitting…") || !!branchLink("Faux part 1");' 10 &&
        [[ "$(jsf 'return document.body.innerText.includes("Splitting…");')" == true ]] && splitting=yes
      if wait_jsf 'return !!branchLink("Faux part 1") && !!branchLink("Faux part 2");' 30; then
        detail="fork card lists Faux part 1 and Faux part 2 (Splitting… seen: $splitting)"
        if [[ "$(jsf 'return txt(branchRow("Faux part 2")).includes("Waits on: Faux part 1");')" == true ]]; then
          record split-with-ai PASS "$detail; Faux part 2 shows Waits on: Faux part 1"
        else
          record split-with-ai FAIL "$detail, but Faux part 2 does not show Waits on: Faux part 1"
        fi
      else
        record split-with-ai FAIL "no drafts after 30 s; card: $(jsf 'return all("section[data-fork-group]").map(txt).join(" | ");' 2>/dev/null)"
      fi
    else
      record split-with-ai FAIL "could not open the dialog and press Split with AI"
    fi
    close_dialogs
  fi
  shot 04-split-with-ai

  # 5. Side quest: the toast's Open goes to the new draft, which shows its brief. The small
  # model answers only a split, so the brief is the user's own words.
  if need setup side-quest; then
    menu_item "Spin off a side quest"
    rc=$?
    if ((rc == 2)); then
      record side-quest SKIP "Thread actions has no Spin off a side quest item"
    elif wait_jsf 'const d = dialog("Fork conversation");
return !!d && txt(d.querySelector("[role=tab][aria-selected=true]")) === "Side quest";' 5 &&
      ab find label "Title" fill "Verify side quest" >/dev/null &&
      ab find label "Instruction" fill "check the README" >/dev/null &&
      ab find role button click --name "Start side quest" >/dev/null &&
      wait_jsf 'return document.body.innerText.includes("Started side quest “Verify side quest”");' 20; then
      if click_el 'return all("[data-sonner-toast] button").find((b) => txt(b) === "Open");' &&
        wait_jsf 'return flat().includes("Goal: Verify side quest. check the README");' 30; then
        record side-quest PASS "toast Open went to $(js 'location.pathname'); the thread shows its brief"
      else
        record side-quest FAIL "side quest started but its thread never showed the brief Goal: Verify side quest. check the README"
      fi
    else
      record side-quest FAIL "no Started side quest toast (or the Side quest tab did not open)"
    fi
    close_dialogs
  fi
  shot 05-side-quest

  # 6. Open the manual branch, from the parent's fork card or the graph.
  if need manual-draft open-branch; then
    ab open "$ORIGIN$FORK_ROOT" >/dev/null
    if wait_js '!!document.querySelector("textarea[aria-label=\"Message text\"]")' 10 && open_branch "Verify branch A"; then
      record open-branch PASS "on $(js 'location.pathname'); crumbs: $(jsf 'return txt(crumbs());')"
    else
      record open-branch FAIL "neither the fork card nor the graph opened Verify branch A; at $(js 'location.href' 2>/dev/null)"
    fi
  fi
  shot 06-open-branch
}

# ---------------------------------------------------------------------------------------------
# lineage: W10.1 breadcrumbs and W10.2 Lineage & dependencies.

# The open thread's "Move after…" dialog.
open_move() {
  menu_item "Move after" &&
    wait_js '!!document.querySelector("[role=dialog] [role=radio]")' 10
}

# move_offers TITLE: the dialog lists the node.
move_offers() {
  [[ "$(jsf "return all('[role=dialog] label').some((e) => txt(e).endsWith($(json "$1")));")" == true ]]
}

# move_after TITLE: moves the open thread after that node.
move_after() {
  open_move &&
    click_el "return all('[role=dialog] label').find((e) => txt(e).endsWith($(json "$1")));" &&
    ab find role button click --name "Move" --exact >/dev/null &&
    wait_js '!document.querySelector("[role=dialog]")' 15
}

journey_lineage() {
  local rc
  ensure_paired
  ensure_project

  # 1. The HEAD proposes three children (packages/host/src/features/testing/scripted-tree.ts): Faux
  # part 2 and 3 wait on part 1, and part 2 also on part 3, so both stay drafts: only a draft takes a
  # new dependency. Two user forks, Sibling A and B, make a fork group: proposed children have none.
  if need add-project setup; then
    if start_chat "core: plan a lineage" && approve_split &&
      wait_jsf 'return conversation().includes("The agents started.");' 30 &&
      manual_draft "Sibling A" && manual_draft "Sibling B"; then
      ROOT_PATH="$(js 'location.pathname')"
      ab open "$ORIGIN/p/$PROJECT_ID/r/$(js "location.pathname.split('/r/')[1]?.split('/')[0] ?? ''")" >/dev/null
      if graph_has "Faux part 1" "Faux part 2" "Faux part 3" "Sibling A" "Sibling B"; then
        record setup PASS "root at $ROOT_PATH has three proposed children and two forks"
      else
        record setup FAIL "children missing on the graph: $(graph_cards 2>/dev/null)"
      fi
    else
      record setup FAIL "no root with children and forks; at $(js 'location.href' 2>/dev/null): $(jsf 'return conversation().slice(-200);' 2>/dev/null)"
    fi
    close_dialogs
  fi
  shot 01-setup

  # 2. Breadcrumbs: the root › Faux part 2, the root a link.
  if need setup breadcrumbs; then
    if open_branch "Faux part 2" &&
      wait_jsf 'return all("a", crumbs()).some((a) => txt(a).includes("plan a lineage"));' 5; then
      record breadcrumbs PASS "crumbs: $(jsf 'return txt(crumbs()).replace(/\s+/g, " ");')"
    else
      record breadcrumbs FAIL "crumbs: $(jsf 'return txt(crumbs()) || "none";' 2>/dev/null)"
    fi
  fi
  shot 02-breadcrumbs

  # On a phone the header leads back to the list and to the agents next to this one (PA-7).
  if need breadcrumbs phone-neighbours; then
    local here there top
    here="$(js 'location.pathname')"
    ab set viewport 390 500 >/dev/null
    wait_js '!!document.querySelector("nav[aria-label=\"Agents in this session\"] a")' 10 || true
    shot 02b-phone-neighbours
    click_el 'return document.querySelector("nav[aria-label=\"Agents in this session\"] a");' || true
    wait_js "location.pathname !== '$here' && location.pathname.includes('/t/')" 10 || true
    there="$(js 'location.pathname')"
    # The app header stays on top of a chat longer than the screen.
    ab open "$ORIGIN$ROOT_PATH" >/dev/null
    wait_js 'document.documentElement.scrollHeight > innerHeight + 100' 10 || true
    top="$(js '(scrollTo(0, document.documentElement.scrollHeight), scrollY > 60 ? document.querySelector("header").getBoundingClientRect().top : "the chat is too short to scroll")')"
    click_el 'return all("[data-top-bar] a").find((a) => txt(a) === "Sessions");' || true
    if [[ "$there" != "$here" && "$top" == 0 ]] && wait_js 'location.pathname.endsWith("/terminal")' 10; then
      record phone-neighbours PASS "$here stepped to $there; the header stays on top; Sessions opens the list"
    else
      record phone-neighbours FAIL "$here -> $there; header top: $top; at $(js 'location.pathname')"
    fi
    ab set viewport 1280 900 >/dev/null
    ab open "$ORIGIN$here" >/dev/null
    wait_js '!!document.querySelector("nav[aria-label=\"Thread path\"]")' 10 || true
  fi

  # 3. Thread actions -> Lineage & graph: path, waits on Faux part 1 and 3.
  if need breadcrumbs lineage-panel; then
    menu_item "Lineage & graph"
    rc=$?
    if ((rc == 2)); then
      record lineage-panel SKIP "Thread actions has no Lineage & graph item"
    elif wait_jsf 'return !!dialog("Lineage & dependencies") && !!panelSection("Siblings") && !!panelSection("Waits on");' 10 &&
      wait_jsf 'return txt(panelSection("Path")).includes("plan a lineage")
  && ["Faux part 1", "Faux part 3"].every((t) => all("a", panelSection("Waits on")).some((a) => txt(a) === t));' 10; then
      record lineage-panel PASS "path holds the root; Waits on Faux part 1 and Faux part 3"
    else
      record lineage-panel FAIL "panel: $(jsf 'return txt(dialog("Lineage & dependencies")).replace(/\s+/g, " ");' 2>/dev/null)"
    fi
  fi
  shot 03-lineage-panel

  # 4. Remove one dependency, then link it again from the search. Part 3 keeps part 2 a draft.
  if need lineage-panel unlink-dependency; then
    if ab find role button click --name "Remove Faux part 1" >/dev/null &&
      wait_jsf 'const waits = all("a", panelSection("Waits on")).map(txt); return waits.length === 1 && waits[0] === "Faux part 3";' 10; then
      record unlink-dependency PASS "Waits on only Faux part 3"
    else
      record unlink-dependency FAIL "Waits on: $(jsf 'return txt(panelSection("Waits on"));' 2>/dev/null)"
    fi
  fi
  if need unlink-dependency link-dependency; then
    if link_waits_on "Faux part 1"; then
      record link-dependency PASS "picked Faux part 1 from the search; Waits on lists it again"
    else
      record link-dependency FAIL "Waits on: $(jsf 'return txt(panelSection("Waits on"));' 2>/dev/null)"
    fi
  fi
  shot 04-dependency

  # 5. A cycle is refused: part 2 waits on part 3, so part 3 (a draft too) cannot wait on part 2.
  if need link-dependency cycle-refused; then
    close_dialogs
    if open_branch "Faux part 3" && menu_item "Lineage & graph" &&
      wait_jsf 'return !!panelSection("Waits on");' 10 &&
      ab find role button click --name "Link a thread this waits on…" >/dev/null &&
      ab find placeholder "Search threads in this root…" fill "Faux part 2" >/dev/null; then
      if ! click_el 'return all("[role=dialog] [cmdk-item]").find((e) => txt(e).startsWith("Faux part 2"));'; then
        record cycle-refused PASS "Faux part 2 is not offered as a candidate"
      elif wait_jsf 'return txt(panelSection("Waits on")?.querySelector("[role=alert]")) !== "";' 10 &&
        [[ "$(jsf 'const s = panelSection("Waits on"); return !txt(s.querySelector("[role=alert]")).includes("already started") && !all("a", s).some((a) => txt(a) === "Faux part 2");')" == true ]]; then
        record cycle-refused PASS "refused: $(jsf 'return txt(panelSection("Waits on").querySelector("[role=alert]"));')"
      else
        record cycle-refused FAIL "not refused as a cycle; Waits on: $(jsf 'return txt(panelSection("Waits on"));' 2>/dev/null)"
      fi
    else
      record cycle-refused FAIL "could not open Link a thread this waits on… on Faux part 3"
    fi
    shot 05-cycle-refused
  fi
  close_dialogs

  # 5b. Move Faux part 2 from after part 3 to after part 1 and back. Then drop part 3 and let part 2
  # move up: the dialog leaves out the node it comes after now, so it no longer offers part 1.
  if need setup move-node; then
    if open_branch "Faux part 2" && move_after "Faux part 1" && open_move && ! move_offers "Faux part 1" &&
      close_dialogs && move_after "Faux part 3" && open_move && ! move_offers "Faux part 3"; then
      record move-node PASS "Faux part 2 moved after part 1, then back after part 3"
    else
      record move-node FAIL "dialog: $(jsf 'return txt(document.querySelector("[role=dialog]")).replace(/\s+/g, " ") || "none";' 2>/dev/null)"
    fi
    shot 05b-move-node
    close_dialogs
  fi
  if need move-node drop-choice; then
    if open_branch "Faux part 3" && menu_item "Drop branch" &&
      wait_jsf 'return txt(document.querySelector("[role=alertdialog]")).includes("1 node that has not started comes after it");' 10 &&
      shot 05c-drop-choice &&
      ab find role radio click --name "Move it up into this place" >/dev/null &&
      ab find role button click --name "Drop branch" >/dev/null &&
      wait_js '!document.querySelector("[role=alertdialog]")' 15 &&
      open_branch "Faux part 2" && open_move && ! move_offers "Faux part 1" && ! move_offers "Faux part 3"; then
      record drop-choice PASS "Faux part 3 dropped; Faux part 2 comes after part 1"
    else
      record drop-choice FAIL "dialog: $(jsf 'return txt(document.querySelector("[role=dialog], [role=alertdialog]")).replace(/\s+/g, " ") || "none";' 2>/dev/null)"
    fi
    close_dialogs
  fi

  # 6. On the fork Sibling B: Siblings lists Sibling A, 0/1 done, and its chip opens it.
  if need setup sibling-chip; then
    if open_branch "Sibling B" && menu_item "Lineage & graph" &&
      wait_jsf 'return /siblings · 0\/1 done/i.test(txt(panelSection("Siblings")));' 10 &&
      click_el 'return all("a", panelSection("Siblings")).find((a) => txt(a).startsWith("Sibling A"));' &&
      wait_jsf 'return openThreadIs("Sibling A");' 15; then
      record sibling-chip PASS "Siblings · 0/1 done; the chip opened Sibling A ($(js 'location.pathname'))"
    else
      record sibling-chip FAIL "at $(js 'location.href' 2>/dev/null); panel: $(jsf 'return txt(dialog("Lineage & dependencies")).replace(/\s+/g, " ") || "not open";' 2>/dev/null)"
    fi
    close_dialogs
  fi
  shot 06-sibling-chip

  # 7. Complete Sibling A after a turn of its own; then the parent's fork card shows Done.
  if need sibling-chip complete-sibling; then
    if send_wait "Finish Sibling A" &&
      wait_js '!!document.querySelector("button[aria-label=\"Done: complete this branch\"]")' 10 &&
      ab find role button click --name "Done: complete this branch" >/dev/null &&
      wait_js '!document.querySelector("button[aria-label=\"Done: complete this branch\"]")' 45; then
      record complete-sibling PASS "Sibling A completed: its Done button is gone"
    else
      record complete-sibling FAIL "Sibling A did not complete; at $(js 'location.pathname' 2>/dev/null)"
    fi
  fi
  if need complete-sibling card-done; then
    if ab open "$ORIGIN$ROOT_PATH" >/dev/null &&
      wait_jsf 'return !!branchRow("Sibling A")?.querySelector("[data-tone=done]");' 15; then
      record card-done PASS "fork card row: $(jsf 'return txt(branchRow("Sibling A")).replace(/\s+/g, " ");')"
    else
      record card-done FAIL "Sibling A row on the parent's fork card: $(jsf 'return txt(branchRow("Sibling A")).replace(/\s+/g, " ") || "none";' 2>/dev/null)"
    fi
  fi
  shot 07-complete-sibling

  # 8. On Sibling B: Siblings 1/1 done and a pull prompt; Pull takes the summary in.
  if need complete-sibling pull-prompt; then
    if open_branch "Sibling B" && menu_item "Lineage & graph" &&
      wait_jsf 'return /siblings · 1\/1 done/i.test(txt(panelSection("Siblings")))
  && !!document.querySelector("[role=dialog] [aria-label=\"Pull Sibling A\"]");' 15; then
      record pull-prompt PASS "Siblings · 1/1 done; prompt: $(jsf 'return txt(document.querySelector("[role=dialog] ul[aria-label=\"Pull prompts\"]")).replace(/\s+/g, " ");')"
    else
      record pull-prompt FAIL "panel: $(jsf 'return txt(dialog("Lineage & dependencies")).replace(/\s+/g, " ") || "not open";' 2>/dev/null)"
    fi
  fi
  shot 08-pull-prompt
  if need pull-prompt pull-summary; then
    if ab find role button click --name "Pull Sibling A" >/dev/null &&
      wait_js '!document.querySelector("[role=dialog] [aria-label=\"Pull Sibling A\"]")' 15; then
      close_dialogs
      if wait_jsf 'return all("section[aria-label=Conversation] [data-role=pulled-summary]").some((e) => txt(e).includes("Pulled summary from Sibling A"));' 15; then
        record pull-summary PASS "prompt gone; transcript shows Pulled summary from Sibling A"
      else
        record pull-summary FAIL "prompt gone, but no Pulled summary row; transcript ends: $(jsf 'return conversation().slice(-250);' 2>/dev/null)"
      fi
    else
      record pull-summary FAIL "prompt still shown: $(jsf 'return txt(dialog("Lineage & dependencies")).replace(/\s+/g, " ");' 2>/dev/null)"
    fi
  fi
  shot 09-pull-summary

  # 9. Open in Tree, focused on this thread.
  if need lineage-panel open-graph; then
    if wait_jsf 'return !!dialog("Lineage & dependencies");' 2 || { menu_item "Lineage & graph" &&
      wait_jsf 'return !!dialog("Lineage & dependencies");' 10; }; then
      if ab find role link click --name "Open in Tree" >/dev/null &&
        wait_js '/^\/p\/[^/]+\/r\//.test(location.pathname) && !location.pathname.includes("/t/") && new URLSearchParams(location.search).has("focus")' 10; then
        record open-graph PASS "at $(js 'location.pathname + location.search')"
      else
        record open-graph FAIL "at $(js 'location.href' 2>/dev/null)"
      fi
    else
      record open-graph FAIL "could not open the lineage panel"
    fi
  fi
  shot 10-open-graph
}

# ---------------------------------------------------------------------------------------------
# file-viewer: W10.7 file links and the file viewer.

journey_file_viewer() {
  local LINK='[data-file-link="src/verify.ts"]' MISSING='[data-file-link="nope/missing.ts"]'
  ensure_paired
  ensure_project

  # 1. A reply that names a file with a line range, and a file that does not exist.
  if need add-project setup; then
    if new_chat "Files root" && send_wait 'Open `src/verify.ts:3-5` and `nope/missing.ts`' "Both paths are named."; then
      record setup PASS "the scripted reply names both paths as inline code"
    else
      record setup FAIL "no chat with a reply; at $(js 'location.href' 2>/dev/null)"
    fi
  fi
  shot 01-setup

  # 2. The path in the reply is a link; the same path in the user's message is not.
  if need setup file-link; then
    if wait_js "!!document.querySelector('section[aria-label=Conversation] $LINK')" 10; then
      local count
      count="$(js "document.querySelectorAll('section[aria-label=Conversation] $LINK').length")"
      if [[ "$count" == 1 ]]; then
        record file-link PASS "one link for src/verify.ts (the reply); the user message is not linked"
      else
        record file-link FAIL "$count links for src/verify.ts; expected 1 (user messages are not linked)"
      fi
    elif [[ "$(js 'document.querySelectorAll("[data-file-link]").length')" == 0 ]]; then
      record file-link SKIP "no [data-file-link] anywhere: this build has no file links"
    else
      record file-link FAIL "file links exist but none for src/verify.ts"
    fi
  fi

  # 3. Clicking opens the viewer: the path, 40 numbered lines, lines 3-5 selected.
  if need file-link open-viewer; then
    # window.__fvLink keeps the clicked link, so escape-closes can tell a remounted link apart.
    if click_el "return (window.__fvLink = document.querySelector('section[aria-label=Conversation] $LINK'));" &&
      wait_jsf 'const v = document.querySelector("aside[aria-label=\"File viewer\"]");
return txt(v?.querySelector("h2")) === "src/verify.ts" &&
  all("[data-testid=file-line] span[style]", v).some((s) => !/^(|inherit)$/.test(s.style.getPropertyValue("--sdm-c"))) &&
  all("[data-testid=file-line]", v).length === 40;' 15; then
      # Highlighted (a real token colour) and exactly 40 lines: a final newline adds no line.
      record open-viewer PASS "viewer shows src/verify.ts, $(js 'document.querySelectorAll("aside[aria-label=\"File viewer\"] [data-testid=file-line]").length') rendered lines (file has 40); header: $(jsf 'return txt(document.querySelector("aside[aria-label=\"File viewer\"] header")).replace(/\s+/g, " ");'); clicked link still in the page: $(js 'window.__fvLink?.isConnected ?? "unknown"')"
    else
      record open-viewer FAIL "viewer: $(jsf 'return txt(document.querySelector("aside[aria-label=\"File viewer\"]")).slice(0, 200) || "not open";' 2>/dev/null)"
    fi
  fi
  shot 02-open-viewer
  if need open-viewer line-selection; then
    local selected
    selected="$(jsf 'const lines = all("aside[aria-label=\"File viewer\"] [data-testid=file-line]");
return lines.flatMap((l, i) => (l.dataset.selected === "true" ? [i + 1] : [])).join(",");')"
    [[ "$selected" == "3,4,5" ]] && record line-selection PASS "selected lines 3,4,5" ||
      record line-selection FAIL "selected lines: ${selected:-none}"
    [[ "$(js '!!document.querySelector("aside[aria-label=\"File viewer\"] [aria-label=\"Copy path\"]")')" == true ]] &&
      record copy-path PASS "Copy path button present (not clicked: headless clipboard)" ||
      record copy-path FAIL "no Copy path button in the viewer header"
  fi

  # 4. Escape closes the viewer and puts focus back on the link.
  if need open-viewer escape-closes; then
    ab press Escape >/dev/null
    if wait_js "!document.querySelector('aside[aria-label=\"File viewer\"]') && document.activeElement?.matches('$LINK')" 5; then
      record escape-closes PASS "viewer closed; focus is on the src/verify.ts link"
    else
      record escape-closes FAIL "viewer open: $(js '!!document.querySelector("aside[aria-label=\"File viewer\"]")'); clicked link still in the page: $(js 'window.__fvLink?.isConnected ?? "unknown"'); focus on: $(js 'document.activeElement?.outerHTML.slice(0, 120) ?? "none"')"
    fi
  fi
  shot 03-escape-closes

  # 5. A path that matches nothing: the viewer says so.
  if need file-link missing-file; then
    if click_el "return document.querySelector('section[aria-label=Conversation] $MISSING');" &&
      wait_js 'document.querySelector("aside[aria-label=\"File viewer\"]")?.innerText.includes("File not found")' 15; then
      record missing-file PASS "viewer: File not found"
    else
      record missing-file FAIL "viewer: $(jsf 'return txt(document.querySelector("aside[aria-label=\"File viewer\"]")).slice(0, 200) || "not open";' 2>/dev/null)"
    fi
    shot 04-missing-file
    ab find role button click --name "Close file" >/dev/null 2>&1 || ab press Escape >/dev/null
    wait_js '!document.querySelector("aside[aria-label=\"File viewer\"]")' 5 || true
  fi

  # 6. On a phone the viewer is a full-screen sheet.
  if need open-viewer phone-sheet; then
    ab set viewport 390 844 >/dev/null
    sleep 0.5
    if click_el "return document.querySelector('section[aria-label=Conversation] $LINK');" &&
      wait_jsf 'const r = document.querySelector("aside[aria-label=\"File viewer\"]")?.getBoundingClientRect();
return !!r && r.width >= innerWidth - 1 && r.height >= innerHeight - 1;' 10; then
      record phone-sheet PASS "viewer covers the 390x844 viewport"
    else
      record phone-sheet FAIL "viewer box: $(js 'JSON.stringify(document.querySelector("aside[aria-label=\"File viewer\"]")?.getBoundingClientRect() ?? null)' 2>/dev/null)"
    fi
    shot 05-phone-sheet
    ab press Escape >/dev/null
    ab set viewport 1280 900 >/dev/null
  fi
}

# ---------------------------------------------------------------------------------------------
# pair-dialog: ⋯ → Pair a device (features/pairing.md, "Pair a device dialog").

# By its title: the ⋯ menu is a role=dialog popover that also contains the words "Pair a device".
PAIR_DIALOG='all("[role=dialog]").find((d) => d.querySelector("h2")?.textContent === "Pair a device")'
PAIR_QR='[role=dialog] svg[role=img][aria-label="QR code for the pairing link"]'
# The link in the dialog's read-only field. A credential: compared and opened, never printed.
PAIR_LINK_VALUE='document.querySelector("[role=dialog] input[readonly]")?.value ?? ""'

# open_pair_dialog: ⋯ → Pair a device; 0 once the dialog shows its link (or its error).
open_pair_dialog() {
  click_el 'return document.querySelector("button[aria-label=More]");' || return 1
  wait_jsf 'return all("[role=dialog] nav[aria-label=\"Menu actions\"] button").some((b) => txt(b).startsWith("Pair a device"));' 5 || return 1
  click_el 'return all("[role=dialog] nav[aria-label=\"Menu actions\"] button").find((b) => txt(b).startsWith("Pair a device"));' || return 1
  wait_jsf "const d = $PAIR_DIALOG; return !!d && (!!d.querySelector('input[readonly]')?.value || txt(d).includes(\"Couldn't make a pairing link\"));" 10
}

close_pair_dialog() {
  ab press Escape >/dev/null
  wait_jsf "return !$PAIR_DIALOG;" 5
}

journey_pair_dialog() {
  local first_link="" link=""
  ensure_paired
  ensure_project

  # 1. The ⋯ menu lists Pair a device, and the row opens the dialog with a fresh link. The faux
  #    instance listens on 127.0.0.1, so the server answers reachable: false and the dialog warns.
  if need add-project open-dialog; then
    ab open "$ORIGIN/p/$PROJECT_ID/terminal/all" >/dev/null
    wait_js '!!document.querySelector("button[aria-label=More]")' 15 || true
    if open_pair_dialog; then
      first_link="$(js "$PAIR_LINK_VALUE")"
      [[ "$first_link" == "$ORIGIN/pair#ott="* ]] &&
        record open-dialog PASS "⋯ → Pair a device opened the dialog; its link is on $ORIGIN/pair#ott=…" ||
        record open-dialog FAIL "dialog: $(jsf "return txt($PAIR_DIALOG).slice(0, 200);" 2>/dev/null)"
    else
      record open-dialog FAIL "no Pair a device dialog with a link; at $(js 'location.href' 2>/dev/null)"
    fi
  fi
  shot 01-open-dialog
  if need open-dialog loopback-warning; then
    if wait_jsf "const d = $PAIR_DIALOG; return txt(d).includes(\"Your phone can't reach this server yet.\") && txt(d).includes('tailscale serve --bg $ORIGIN') && !d.querySelector('svg[role=img]') && all('button', d).some((b) => txt(b) === 'Copy');" 5; then
      record loopback-warning PASS "warning with tailscale serve --bg $ORIGIN, no QR, link and Copy kept"
    else
      record loopback-warning FAIL "dialog: $(jsf "return txt($PAIR_DIALOG).replace(/\\s+/g, ' ').slice(0, 300);" 2>/dev/null)"
    fi
    close_pair_dialog || true
  fi

  # 2. The QR code. A loopback server never answers reachable: true, so a page-side fetch wrapper
  #    flips that one flag on /api/pair-links responses; the link itself is the server's.
  if need open-dialog qr-visible; then
    jsf 'if (!window.__pairReachable) {
  window.__pairReachable = true;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await real(input, init);
    const url = typeof input === "string" ? input : input.url;
    if (!url.includes("/api/pair-links") || !response.ok) return response;
    const body = await response.json();
    return new Response(JSON.stringify({ ...body, reachable: true }), { status: response.status, headers: response.headers });
  };
}
return true;' >/dev/null
    if open_pair_dialog && wait_jsf "const qr = document.querySelector('$PAIR_QR');
const r = qr?.getBoundingClientRect();
return !!r && r.width >= 150 && r.height >= 150 && /Expires in [0-9]:[0-9]{2}/.test(txt($PAIR_DIALOG)) && txt($PAIR_DIALOG).includes(\"Works once. Scan with the phone's camera.\");" 10; then
      record qr-visible PASS "QR $(jsf "const r = document.querySelector('$PAIR_QR').getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height);") with $(jsf "return (txt($PAIR_DIALOG).match(/Expires in [0-9]:[0-9]{2}/) ?? [''])[0];")"
    else
      record qr-visible FAIL "dialog: $(jsf "return txt($PAIR_DIALOG).replace(/\\s+/g, ' ').slice(0, 300);" 2>/dev/null)"
    fi
    shot 02-qr-visible
  fi

  # 3. Each open mints a new link.
  if need qr-visible fresh-link; then
    link="$(js "$PAIR_LINK_VALUE")"
    [[ "$link" == "$ORIGIN/pair#ott="* && "$link" != "$first_link" ]] &&
      record fresh-link PASS "the second open shows a different link than the first" ||
      record fresh-link FAIL "second link is the same as the first, or missing"
  fi

  # 4. The minted link pairs a browser with no cookie.
  if need fresh-link link-pairs; then
    close_pair_dialog || true
    (
      export AGENT_BROWSER_SESSION="$BROWSER_SESSION-pair-dialog"
      ab open "$link" >/dev/null
      ok=1
      wait_jsf "return $LANDED;" 15 && session_paired && ok=0
      ab close >/dev/null 2>&1
      exit "$ok"
    ) && record link-pairs PASS "a fresh browser session opened the dialog's link and GET /api/chats is 200" ||
      record link-pairs FAIL "the dialog's link did not pair a fresh browser session"
  fi

  # 5. On a 375px phone the dialog is a bottom sheet that fits the width: no sideways scroll.
  if need qr-visible phone-fit; then
    ab set viewport 375 812 >/dev/null
    sleep 0.5
    if open_pair_dialog && wait_jsf "const d = $PAIR_DIALOG;
const r = d?.getBoundingClientRect();
const qr = document.querySelector('$PAIR_QR')?.getBoundingClientRect();
return !!r && !!qr && r.left >= 0 && r.right <= innerWidth + 0.5 && d.scrollWidth <= d.clientWidth && qr.right <= innerWidth;" 10; then
      record phone-fit PASS "sheet $(jsf "const r = $PAIR_DIALOG.getBoundingClientRect(); return Math.round(r.width) + 'px wide';") in a 375px viewport, no sideways scroll"
    else
      record phone-fit FAIL "box: $(jsf "const d = $PAIR_DIALOG; return JSON.stringify({ rect: d?.getBoundingClientRect(), scrollWidth: d?.scrollWidth, clientWidth: d?.clientWidth });" 2>/dev/null)"
    fi
    shot 03-phone-fit
    close_pair_dialog || true
    ab set viewport 1280 900 >/dev/null
  fi
}

# ---------------------------------------------------------------------------------------------

for name in $NAMES; do
  begin_journey "$name"
  "journey_${name//-/_}"
  end_journey
done

echo
printf '%s\n' "$TOTALS" | sed '/^$/d'
echo "summary: $SUMMARY"
exit "$FAILED"
