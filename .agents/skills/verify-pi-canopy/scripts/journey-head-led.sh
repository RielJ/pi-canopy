#!/usr/bin/env bash
# The HEAD-led feature journey (thread-structure AC-B9) through the real pi-canopy web app
# (agent-browser, `just start-faux`): compose a feature on Improve, launch the plan with a yes,
# settle both nodes, the HEAD judges and marks the feature done, confirm the merge into base.
#
#   journey-head-led.sh [RUN_DIR]
#
# Kept apart from journey.sh while that file has another session's uncommitted work; fold it in
# as `journey.sh head-led` once that lands. The helpers below are a copy of journey.sh's, cut to
# what this journey uses.
#
# The faux model scripts the agents (packages/server/src/app/faux-model.ts): `[faux: plan]` makes
# the driver propose Faux node A and Faux node B, "yes" launches the plan with a handoff doc, and
# the HEAD's settle turn calls mark_feature_done.
#
# RUN_DIR (from `driver.sh launch`) drives that instance and leaves it running; without it the
# script launches its own instance and cleans up at exit (KEEP_RUN=1 keeps it). A fresh instance is
# safest: an instance with other projects but not the scratch repo fails add-project.
#
# Output: one line per step, `PASS|FAIL  head-led/<step>: <detail>`, plus RUN_DIR/head-led/
# results.tsv and screenshots RUN_DIR/head-led/NN-*.png. A step whose earlier step failed is a
# FAIL. Exit: 0 no FAIL, 1 a step failed, 2 usage error.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRIVER="$HERE/driver.sh"
# shellcheck source=driver.sh
source "$DRIVER"

RUN=""
case "${1:-}" in
  -h | --help)
    echo "usage: journey-head-led.sh [RUN_DIR]" >&2
    exit 2
    ;;
  "") ;;
  *)
    RUN="${1%/}"
    [[ -f "$RUN/state.env" ]] || {
      echo "journey-head-led.sh: $RUN has no state.env; pass a RUN_DIR from 'driver.sh launch'" >&2
      exit 2
    }
    ;;
esac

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

J=head-led
J_DIR="$RUN/$J"
mkdir -p "$J_DIR"
printf 'step\tresult\tdetail\n' >"$J_DIR/results.tsv"
J_PASS=0
J_FAIL=0
FAILED=0
status_var() { local key="ST_$1"; echo "${key//[^A-Za-z0-9_]/_}"; }

# record STEP PASS|FAIL DETAIL
record() {
  local step="$1" result="$2" detail="${3//[$'\t\n']/ }"
  printf '%s\t%s\t%s\n' "$step" "$result" "$detail" >>"$J_DIR/results.tsv"
  printf '%-4s  %s/%s: %s\n' "$result" "$J" "$step" "$detail"
  printf -v "$(status_var "$step")" '%s' "$result"
  if [[ "$result" == PASS ]]; then
    J_PASS=$((J_PASS + 1))
  else
    J_FAIL=$((J_FAIL + 1))
    FAILED=1
  fi
}

# need DEP STEP: true when DEP passed; else records STEP as FAIL.
need() {
  local var
  var="$(status_var "$1")"
  [[ "${!var:-}" == PASS ]] && return 0
  record "$2" FAIL "not run: needs $1 (${!var:-not run})"
  return 1
}

shot() {
  local err
  err="$(ab_shot "$J_DIR/$1.png" 2>&1 >/dev/null)" && return 0
  record "shot-$1" FAIL "$(printf '%s\n' "$err" | tail -1)"
}

js() {
  ab eval "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v;try{v=JSON.parse(s)}catch{v=s.trim()}process.stdout.write(typeof v==="string"?v:JSON.stringify(v))})'
}
wait_js() {
  local deadline=$((SECONDS + $2))
  while ((SECONDS < deadline)); do
    [[ "$(js "$1" 2>/dev/null)" == true ]] && return 0
    sleep 0.25
  done
  return 1
}
json() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1"; }

JSLIB='
const all = (s, r = document) => [...r.querySelectorAll(s)];
const txt = (e) => (e?.innerText ?? "").trim();
const flat = (e) => txt(e).replace(/\s+/g, " ");
const conversation = () => txt(document.querySelector("section[aria-label=Conversation]"));
const branchLink = (title) => all("section[data-fork-group] a").find((a) => txt(a) === title);
const branchRow = (title) => branchLink(title)?.closest("li");
const featureBar = () => document.querySelector("section[aria-label=\"Feature branch\"]");
const driverRow = () => all("[aria-label=\"Improve threads\"] li").find((li) => txt(li).includes("Dark mode"));
'
jsf() { js "(() => { $JSLIB
$1
})()"; }
wait_jsf() { wait_js "(() => { $JSLIB
$1
})()" "$2"; }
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

session_paired() { [[ "$(js 'fetch("/api/threads").then(r => r.status)' 2>/dev/null)" == 200 ]]; }
LANDED='location.pathname.endsWith("/chats") || !!document.querySelector("input[aria-label=\"Folder path\"]")'

ensure_paired() {
  ab open "$ORIGIN/chats" >/dev/null
  if session_paired; then
    record pair PASS "session already paired"
    return
  fi
  "$DRIVER" pair "$RUN" >/dev/null
  if wait_js "$LANDED" 15 && session_paired; then
    record pair PASS "paired from the printed link"
  else
    record pair FAIL "not paired; at $(js 'location.href' 2>/dev/null)"
  fi
}

ensure_scratch_repo() {
  [[ -n "${SCRATCH_REPO:-}" && -d "${SCRATCH_REPO:-}/.git" ]] && return 0
  SCRATCH_REPO="$(cd "$(mktemp -d "$SCRATCH_HOME/verify-repo.XXXXXX")" && pwd -P)"
  echo "SCRATCH_REPO='$SCRATCH_REPO'" >>"$RUN/state.env"
  (
    cd "$SCRATCH_REPO" && git init -q -b main && echo "# verify" >README.md &&
      git add -A && git -c user.name=verify -c user.email=verify@example.com commit -qm init
  )
}

project_id() {
  jsf "return fetch('/api/projects').then((r) => r.json())
  .then(({ projects }) => projects.find((p) => p.path === $(json "$SCRATCH_REPO") && !p.removedAt)?.id ?? '');"
}

ensure_project() {
  PROJECT_ID=""
  ensure_scratch_repo
  ab open "$ORIGIN/chats" >/dev/null
  wait_js "$LANDED" 15 || true
  PROJECT_ID="$(project_id 2>/dev/null)"
  if [[ -n "$PROJECT_ID" ]]; then
    record add-project PASS "project $PROJECT_ID already holds $SCRATCH_REPO"
    return
  fi
  if [[ "$(js '!!document.querySelector("input[aria-label=\"Folder path\"]")')" != true ]]; then
    record add-project FAIL "no Add project dialog and no project at $SCRATCH_REPO (use a fresh instance)"
    return
  fi
  ab find label "Folder path" fill "$SCRATCH_REPO" >/dev/null
  wait_jsf 'return all("[role=dialog] button[type=submit]").some((b) => txt(b) === "Add project" && !b.disabled);' 10 || true
  ab find role button click --name "Add project" >/dev/null
  if wait_jsf 'return all("[role=dialog] button").some((b) => txt(b) === "Skip") || /^\/p\/[^/]+/.test(location.pathname);' 10 &&
    [[ "$(jsf 'return all("[role=dialog] button").some((b) => txt(b) === "Skip");')" == true ]]; then
    ab find role button click --name "Skip" >/dev/null
  fi
  if wait_js '/^\/p\/[^/]+(\/chats)?$/.test(location.pathname) && !document.querySelector("[role=dialog]")' 15 &&
    PROJECT_ID="$(project_id 2>/dev/null)" && [[ -n "$PROJECT_ID" ]]; then
    record add-project PASS "added $SCRATCH_REPO as project $PROJECT_ID"
  else
    record add-project FAIL "no project at $SCRATCH_REPO; at $(js 'location.href' 2>/dev/null)"
  fi
}

# send TEXT: type TEXT in this chat's composer and send it.
send() {
  wait_js '!!document.querySelector("textarea[aria-label=\"Message text\"]")' 10 || return 1
  ab find label "Message text" fill "$1" >/dev/null &&
    ab find role button click --name "Send" >/dev/null
}

open_improve() {
  ab open "$ORIGIN/p/$PROJECT_ID/improve" >/dev/null
  # The composer is there with or without drivers; the Improve threads list only with one.
  wait_js '!!document.querySelector("textarea[aria-label=\"Change description\"]")' 15
}

# ---------------------------------------------------------------------------------------------

echo
echo "== journey $J"
ab set viewport 1280 900 >/dev/null 2>&1 || true
ensure_paired
if [[ "$(eval echo "\${$(status_var pair):-}")" == PASS ]]; then ensure_project; else record add-project FAIL "not run: needs pair"; fi

# 1. Compose: describe the feature on Improve; the driver proposes the two-node plan.
DRIVER_URL=""
if need add-project compose; then
  if open_improve &&
    wait_js '!!document.querySelector("textarea[aria-label=\"Change description\"]")' 10 &&
    ab fill 'textarea[aria-label="Change description"]' "Dark mode [faux: plan]" >/dev/null &&
    wait_js '!!document.querySelector("button[aria-label=Send]:not(:disabled)")' 10 &&
    ab find role button click --name "Send" >/dev/null &&
    wait_js '!!document.querySelector("textarea[aria-label=\"Message text\"]")' 15 &&
    wait_jsf 'return conversation().includes("Faux node A") && conversation().includes("Faux node B");' 30; then
    DRIVER_URL="$(js 'location.href')"
    record compose PASS "driver chat shows the plan: Faux node A, Faux node B"
  else
    record compose FAIL "at $(js 'location.pathname' 2>/dev/null); textareas: $(jsf 'return all("textarea").map((t) => t.getAttribute("aria-label") + "=" + t.value).join(", ");' 2>/dev/null); send disabled: $(jsf 'return String(document.querySelector("button[aria-label=Send]")?.disabled);' 2>/dev/null); conversation: $(jsf 'return conversation().slice(-300);' 2>/dev/null)"
  fi
fi
shot 01-compose

# 2. Launch: a yes launches the plan HEAD-led; the Improve row shows the feature and its HEAD chat.
HEAD_URL=""
if need compose launch; then
  if send "yes" && open_improve &&
    wait_jsf 'return /Feature: (Running|Needs you|Done)/.test(txt(driverRow())) && !!driverRow()?.querySelector("a[href*=\"/r/\"]") && all("a", driverRow()).some((a) => txt(a) === "HEAD chat");' 30; then
    HEAD_URL="$(jsf 'return all("a", driverRow()).find((a) => txt(a) === "HEAD chat").href;')"
    record launch PASS "Improve row: $(jsf 'return flat(driverRow());')"
  else
    record launch FAIL "Improve row: $(jsf 'return flat(driverRow()) || "none";' 2>/dev/null)"
  fi
fi
shot 02-launch

# 3. Settle: complete both nodes from the HEAD's fork card.
if need launch settle; then
  ok=1
  for title in "Faux node A" "Faux node B"; do
    t="$(json "$title")"
    if ab open "$HEAD_URL" >/dev/null && wait_jsf "return !!branchLink($t);" 20 &&
      click_el "return branchLink($t);" &&
      wait_js '!!document.querySelector("button[aria-label=\"Done: complete this branch\"]")' 30 &&
      ab find role button click --name "Done: complete this branch" >/dev/null &&
      ab open "$HEAD_URL" >/dev/null &&
      wait_jsf "return !!branchRow($t)?.querySelector('[data-tone=done]');" 45; then
      :
    else
      ok=0
      record settle FAIL "$title row: $(jsf "return flat(branchRow($t)) || 'none';" 2>/dev/null); at $(js 'location.pathname' 2>/dev/null)"
      break
    fi
  done
  ((ok)) && record settle PASS "both nodes Done on the HEAD's fork card"
fi
shot 03-settle

# 4. Judge: the HEAD's settle turn marks the feature done with its summary.
if need settle judge; then
  if ab open "$HEAD_URL" >/dev/null &&
    wait_jsf 'return txt(featureBar()?.querySelector("[data-feature-summary]")).includes("What shipped");' 45; then
    record judge PASS "feature bar: $(jsf 'return flat(featureBar());')"
  else
    record judge FAIL "feature bar: $(jsf 'return flat(featureBar()) || "none";' 2>/dev/null)"
  fi
fi
shot 04-judge

# 5. Confirm the merge: Merge into base, and the Improve row reads Merged.
if need judge merge; then
  if click_el 'return all("button", featureBar()).find((b) => txt(b) === "Merge into base");' &&
    wait_jsf 'return txt(featureBar()).includes("Merged into base");' 30 &&
    open_improve && wait_jsf 'return txt(driverRow()).includes("Feature: Merged");' 30; then
    record merge PASS "Improve row: $(jsf 'return flat(driverRow());')"
  else
    record merge FAIL "feature bar: $(jsf 'return flat(featureBar()) || "none";' 2>/dev/null); row: $(jsf 'return flat(driverRow()) || "none";' 2>/dev/null)"
  fi
fi
shot 05-merge

echo "== journey $J: $J_PASS pass, $J_FAIL fail ($J_DIR/results.tsv)"
[[ -n "$DRIVER_URL" ]] && echo "driver chat: $DRIVER_URL"
exit "$FAILED"
