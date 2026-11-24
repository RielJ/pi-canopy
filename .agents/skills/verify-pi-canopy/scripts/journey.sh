#!/usr/bin/env bash
# The M1 end-to-end journey on a running instance: pair, create a chat on a temp git repo, send a
# message and watch it stream, open the outline (desktop sidebar and phone sheet), paste an image
# into the composer and send it, and check a used pair link shows the rejection text.
#
#   journey.sh RUN_DIR       (RUN_DIR from `driver.sh launch`; run `driver.sh doctor` first)
#
# Writes RUN_DIR/results.tsv (step, PASS|FAIL, detail) and one screenshot per step. Exits 1 if any
# step failed. It never stops at the first failure: later steps still run and report.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRIVER="$HERE/driver.sh"
RUN="${1:?usage: journey.sh RUN_DIR}"
# shellcheck disable=SC1091
source "$RUN/state.env"
export AGENT_BROWSER_SESSION="$BROWSER_SESSION"
RESULTS="$RUN/results.tsv"
printf 'step\tresult\tdetail\n' >"$RESULTS"
FAILED=0

ab() { agent-browser "$@"; }
# JSON-decoded result of a page expression.
js() { ab eval "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);process.stdout.write(typeof v==="string"?v:JSON.stringify(v))})'; }
record() {
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"$RESULTS"
  echo "$2  $1: $3"
  [[ "$2" == PASS ]] || FAILED=1
}
shot() { "$DRIVER" shot "$RUN" "$1" >/dev/null; }
# Poll a page expression until it returns "true", up to $2 seconds.
wait_js() {
  local deadline=$((SECONDS + $2))
  while ((SECONDS < deadline)); do
    [[ "$(js "$1" 2>/dev/null)" == true ]] && return 0
    sleep 0.25
  done
  return 1
}
CONVERSATION='document.querySelector("section[aria-label=Conversation]")?.innerText ?? ""'

# 1. Pair from the printed link. A fresh server has no projects, so the app asks for one (FR-P4).
"$DRIVER" pair "$RUN"
if wait_js 'location.pathname.endsWith("/chats") || !!document.querySelector("input[aria-label=\"Folder path\"]")' 15; then
  status="$(js 'fetch("/api/threads").then(r => r.status)')"
  [[ "$status" == 200 ]] && record pair PASS "landed on $(js 'location.pathname'); GET /api/threads $status" ||
    record pair FAIL "landed on $(js 'location.pathname') but GET /api/threads $status"
else
  record pair FAIL "still on $(js 'location.href') after 15 s"
fi
shot 01-paired

# 1b. Add a temp git repo as the first project. It sits in the throwaway HOME, which the folder
# browser can reach.
SCRATCH_REPO="$(mktemp -d "$SCRATCH_HOME/verify-repo.XXXXXX")"
echo "SCRATCH_REPO='$SCRATCH_REPO'" >>"$RUN/state.env"
(cd "$SCRATCH_REPO" && git init -q -b main && echo "# verify" >README.md && git add -A &&
  git -c user.name=verify -c user.email=verify@example.com commit -qm init)
ab find label "Folder path" fill "$SCRATCH_REPO" >/dev/null
wait_js '[...document.querySelectorAll("[role=dialog] button[type=submit]")].some(b => b.innerText.trim() === "Add project" && !b.disabled)' 10 || true
shot 01b-add-project
ab find role button click --name "Add project" >/dev/null
# The setup step (Save / Skip) only shows when the dialog outlives the add: from a legacy path the
# redirect to the new project closes it first.
if wait_js '[...document.querySelectorAll("[role=dialog] button")].some(b => b.innerText.trim() === "Skip") || /^\/p\/[^/]+/.test(location.pathname)' 10 &&
  [[ "$(js '[...document.querySelectorAll("[role=dialog] button")].some(b => b.innerText.trim() === "Skip")')" == true ]]; then
  ab find role button click --name "Skip" >/dev/null
fi
if wait_js '/^\/p\/[^/]+(\/chats)?$/.test(location.pathname) && !document.querySelector("[role=dialog]")' 15; then
  record add-project PASS "added $SCRATCH_REPO; on $(js 'location.pathname')"
else
  record add-project FAIL "no project page; at $(js 'location.href')"
fi
ab find role link click --name "Chats" >/dev/null
wait_js 'location.pathname.endsWith("/chats")' 10 || true

# 2. Create a chat in that project.
ab find role button click --name "New chat" >/dev/null
ab find label "Title" fill "Verify chat" >/dev/null
ab find label "Repo path" fill "$SCRATCH_REPO" >/dev/null
shot 02-new-chat-dialog
ab find role button click --name "Start chat" >/dev/null
if wait_js '/^\/p\/[^/]+\/r\//.test(location.pathname) && !!document.querySelector("textarea[aria-label=\"Message text\"]")' 15; then
  record create-chat PASS "on $(js 'location.pathname') with the composer"
else
  record create-chat FAIL "no chat page; at $(js 'location.href')"
fi
shot 03-chat-created

# 3. Send a message and see the reply stream in.
ab find label "Message text" fill "Hello from the verify run" >/dev/null
ab find role button click --name "Send" >/dev/null
lengths=()
for _ in $(seq 1 40); do
  n="$(js "($CONVERSATION).match(/Faux reply[^]*?arriving\\./)?.[0].length ?? (($CONVERSATION).match(/Faux reply[^]*/)?.[0].length ?? 0)")"
  lengths+=("$n")
  [[ "$(js "($CONVERSATION).includes(\"shows it arriving.\")")" == true ]] && break
  sleep 0.1
done
shot 04-streamed
distinct="$(printf '%s\n' "${lengths[@]}" | grep -v '^0$' | sort -un | wc -l | tr -d ' ')"
if [[ "$(js "($CONVERSATION).includes(\"You said: \\\"Hello from the verify run\\\". Images received: 0\")")" == true ]] &&
  ((distinct >= 2)); then
  record send-stream PASS "reply grew through $distinct lengths: ${lengths[*]}"
else
  record send-stream FAIL "reply lengths seen: ${lengths[*]}"
fi

# 4. Outline: desktop sidebar lists both messages; clicking one moves there.
if wait_js 'document.querySelectorAll("nav[aria-label=Outline] [data-outline-key]").length >= 2' 5; then
  ab find role button click --name "You Hello from the verify run" >/dev/null
  if wait_js '[...document.querySelectorAll("nav[aria-label=Outline] [aria-current=location]")].some(b => b.innerText.includes("Hello from the verify run"))' 5; then
    record outline-desktop PASS "sidebar lists $(js 'document.querySelectorAll("nav[aria-label=Outline] [data-outline-key]").length') entries; the chosen one is current"
  else
    record outline-desktop FAIL "chosen entry never became aria-current"
  fi
else
  record outline-desktop FAIL "sidebar has $(js 'document.querySelectorAll("nav[aria-label=Outline] [data-outline-key]").length') entries"
fi
shot 05-outline-desktop

# 5. Paste an image into the composer, send it, and see the model receive it.
paste_result="$(js "$(cat "$HERE/paste-image.js")")"
if wait_js '!!document.querySelector("[aria-label=\"Attached images\"] img")' 5; then
  shot 06-image-pasted
  record paste-image PASS "attached after paste ($paste_result)"
  ab find label "Message text" fill "What is in this image?" >/dev/null
  ab find role button click --name "Send" >/dev/null
  if wait_js "($CONVERSATION).includes(\"You said: \\\"What is in this image?\\\". Images received: 1\")" 15; then
    record image-reaches-model PASS "faux model reported Images received: 1"
  else
    record image-reaches-model FAIL "no reply counting the image"
  fi
else
  shot 06-image-pasted
  record paste-image FAIL "no attachment after paste ($paste_result)"
  record image-reaches-model FAIL "skipped: nothing attached"
fi
shot 07-image-sent

# 5b. Pick an image with the file input, then remove it before sending.
node -e 'require("fs").writeFileSync(process.argv[1], Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"))' "$SCRATCH_REPO.picked.png"
wait_js '!document.querySelector("textarea[aria-label=\"Message text\"]")?.placeholder.startsWith("Queue")' 15 || true
ab upload 'input[aria-label="Image files"]' "$SCRATCH_REPO.picked.png" >/dev/null
if wait_js '!!document.querySelector("[aria-label=\"Attached images\"] img")' 5; then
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

# 6b. The chat list shows the new chat; a non-repo path is refused inline.
ab find role link click --name "Chats" >/dev/null
if wait_js '[...document.querySelectorAll("ul[aria-label=Chats] li")].some(li => li.innerText.includes("Verify chat"))' 10; then
  record chat-listed PASS "Chats list has Verify chat"
else
  record chat-listed FAIL "Verify chat not in the Chats list"
fi
shot 08b-chat-list
ab find role button click --name "New chat" >/dev/null
ab find label "Title" fill "Not a repo" >/dev/null
ab find label "Repo path" fill "$SCRATCH_HOME" >/dev/null
ab find role button click --name "Start chat" >/dev/null
# FR-P3: the server refuses a path outside every project before it checks for a repo, with a
# generic code, so the dialog shows it as a form alert rather than on the Repo path field.
if wait_js 'document.querySelector("#root-repo")?.getAttribute("aria-invalid") === "true" || [...document.querySelectorAll("[role=dialog] [role=alert]")].some(e => e.innerText.includes("not a project"))' 10; then
  record bad-repo-refused PASS "refused in the dialog: $(js '[...document.querySelectorAll("[role=dialog] [data-slot=field-error], [role=dialog] [role=alert]")].map(e => e.innerText).join(" ")')"
else
  record bad-repo-refused FAIL "no inline error for a non-repo path"
fi
shot 08c-bad-repo
ab find role button click --name "Cancel" >/dev/null

# 7. A used pair link, in a fresh browser session (no cookie), shows the rejection text.
used_url="$(grep '"msg":"pair a device"' "$RUN/server.log" | tail -1 |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).pairUrl))')"
(
  export AGENT_BROWSER_SESSION="$BROWSER_SESSION-used"
  agent-browser open "$used_url" >/dev/null
  deadline=$((SECONDS + 10))
  text=""
  while ((SECONDS < deadline)); do
    text="$(agent-browser eval 'document.querySelector("[role=alert]")?.innerText ?? ""')"
    [[ "$text" == *"already used"* ]] && break
    sleep 0.25
  done
  agent-browser screenshot "$RUN/09-used-pair-link.png" >/dev/null
  agent-browser close >/dev/null 2>&1
  [[ "$text" == *"already used, has expired, or is not a pi-canopy link"* ]]
) && record used-pair-link PASS "alert names a used or expired link" ||
  record used-pair-link FAIL "alert text missing; see 09-used-pair-link.png"

echo
echo "results: $RESULTS"
exit "$FAILED"
