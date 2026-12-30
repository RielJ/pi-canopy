#!/usr/bin/env bash
# Talk to the local pi-canopy server from a terminal or a pi agent session, over the same HTTP API
# the web app uses. Needs curl and jq.
#
#   canopy-cli.sh trees [--project NAME]       roots, newest first
#   canopy-cli.sh nodes <tree>                 every node in a tree, and how long each has worked
#   canopy-cli.sh read <node> [--last N]       status and the last N assistant replies (default 1)
#   canopy-cli.sh send <node> <text> [--when-busy followUp|steer|interrupt] [--force] [--wait]
#   canopy-cli.sh wait <node> [--timeout SECS] waits until no run is active, then prints `read`
#   canopy-cli.sh watch <tree> [--state FILE] [--timeout SECS]
#                                              waits until the tree needs something, prints it, exits
#   canopy-cli.sh cards <tree>                 the open cards: questions, approvals, build choices
#   canopy-cli.sh answer <tree> <card> <reply>... [--note TEXT]
#
# <tree> and <node> take a thread ID or a URL copied from the web app (`/r/<root>` is the tree's
# HEAD, `/t/<thread>` that node). `--json` before the command prints raw JSON.
#
# With `--tree <tree>` before the command, a node can also be its ID in that tree (`3A.4A`, any
# letter case) or its number (`#14`, quoted): canopy-cli.sh --tree <tree> read 3A.4A
#
# No login: the first call mints a session the way `bun canopy pair` does and keeps its token in
# <dataDir>/cli-token (mode 0600). It is re-minted when the server rejects it. Revoke it with
# `sessions revoke --all`. <dataDir> is $PI_CANOPY_DATA_DIR or ~/.local/share/pi-canopy.
#
# It uses the contract routes: GET /roots, /chats, /threads/:id/header, /threads/:id/rows and
# POST /threads/:id/messages (packages/shared/src/features/**/*-routes.ts).
#
# `watch` ends on a new card, on a node that stopped working (done, failed, your turn), or once
# nothing in the tree runs. Run it in the background and its exit is the tree's message to you. With
# --state it remembers what it reported, so the next `watch` misses nothing and repeats nothing.
#
# `answer` replies: approve or deny (--note says why) for an approval, yes or no for a confirm, the
# option's label for a select (several when it allows them), an option name for a build choice, and
# text for the rest. `reject` refuses a prompt or a build choice. A node must not answer for the
# user, so `answer` stops inside a canopy session.
#
# `send` defaults to --when-busy followUp, so a busy node finishes its run first. `interrupt`
# stops the run and needs --force.
set -euo pipefail

data_dir="${PI_CANOPY_DATA_DIR:-$HOME/.local/share/pi-canopy}"
token_file="$data_dir/cli-token"
json=0
tree=""

die() {
  echo "canopy: $*" >&2
  exit 1
}

command -v jq >/dev/null || die "jq is not installed"
[[ -f "$data_dir/server.json" ]] || die "no server running ($data_dir/server.json missing). Start it with: just canopy"
port=$(jq -r .port "$data_dir/server.json")
base="http://127.0.0.1:$port"

mint_token() {
  local server_dir="$data_dir/current/packages/core" url ott headers token
  [[ -d "$server_dir" ]] || die "no release at $data_dir/current. Run: just release"
  # The data dir is passed on, so `pair` mints in the dir of the server this script talks to.
  url=$(cd "$server_dir" && PI_CANOPY_DATA_DIR="$data_dir" bun src/app/main.ts pair | tail -1) ||
    die "could not mint a pairing token"
  ott="${url##*ott=}"
  [[ -n "$ott" && "$ott" != "$url" ]] || die "could not mint a pairing token"
  headers=$(curl -sS -D - -o /dev/null -X POST "$base/api/auth/one-time-token/verify" \
    -H 'content-type: application/json' -H "origin: $base" \
    --data "$(jq -nc --arg t "$ott" '{token: $t}')")
  token=$(printf '%s\n' "$headers" | sed -nE 's/^[Ss]et-[Aa]uth-[Tt]oken: *([^[:space:]]+).*/\1/p')
  [[ -n "$token" ]] || die "the server did not return a session token"
  (umask 077 && printf '%s\n' "$token" >"$token_file")
}

# api METHOD PATH [BODY]: prints the response body; re-mints the token once on 401.
api() {
  local method=$1 path=$2 body=${3:-} attempt out code
  for attempt in 1 2; do
    [[ -s "$token_file" ]] || mint_token
    local args=(-sS -X "$method" -w '\n%{http_code}' -H "authorization: Bearer $(cat "$token_file")")
    [[ "$method" == GET ]] && args+=(--max-time 60)
    [[ -n "$body" ]] && args+=(-H 'content-type: application/json' --data "$body")
    out=$(curl "${args[@]}" "$base/api$path")
    code="${out##*$'\n'}"
    out="${out%$'\n'*}"
    if [[ "$code" == 401 && $attempt == 1 ]]; then
      rm -f "$token_file"
      continue
    fi
    if [[ "$code" != 2* ]]; then
      echo "$out" | jq -r '.error | "canopy: \(.code): \(.message)"' 2>/dev/null >&2 || echo "canopy: HTTP $code: $out" >&2
      exit 1
    fi
    printf '%s\n' "$out"
    return
  done
}

# An ID in a tree (`3A.4A`, `HEAD`) or a number (`#14`), as `parseNodeRef` in
# packages/shared/src/features/places/node-label.ts reads them.
NODE_REF='^(#?[0-9]+|[Hh][Ee][Aa][Dd]|[1-9][0-9]*[A-Za-z]+(\.[1-9][0-9]*[A-Za-z]+)*)$'

# resolve <ref> [tree]: prints the thread ID for an ID, a short ID, or a web app URL; with a tree
# (--tree unless given), also for a node's ID or number in that tree.
resolve() {
  local ref=$1 within=${2-$tree} chats root_id
  if [[ "$ref" == *://* || "$ref" == /* ]]; then
    local path=${ref#*://*/}
    path="/${path#/}"
    path=${path%%[?#]*}
    if [[ "$path" =~ /t/([^/]+) ]]; then
      ref=${BASH_REMATCH[1]}
    elif [[ "$path" =~ ^/r/([^/]+) ]]; then
      ref=${BASH_REMATCH[1]}
    else
      die "no node in '$ref': open the tree or node in the web app and copy that URL"
    fi
  fi
  chats=$(api GET "/chats?archived=true")
  jq -r --arg r "$ref" '.chats[] | select(.id == $r or .shortId == $r) | .id' <<<"$chats" | head -1 | grep . && return
  [[ "$ref" =~ $NODE_REF ]] || die "no node '$ref'"
  [[ -n "$within" ]] || die "no node '$ref'. For an ID or number in a tree, name the tree: --tree <tree>"
  # The tree itself is never named by an ID in a tree.
  root_id=$(resolve "$within" "") || exit 1
  root_id=$(thread_row "$root_id" | jq -r .rootId)
  api GET "/chats?rootId=$root_id&archived=true" | jq -r --arg r "$ref" '.chats[]
    | select(.nodeLabel == ($r | ascii_upcase) or "\(.number)" == ($r | ltrimstr("#"))) | .id' |
    head -1 | grep . || die "no node '$ref' in tree '$within'"
}

# thread_row <id>: the node's summary (id, shortId, rootId, title, status, ...).
thread_row() { api GET "/threads/$1/header" | jq -c .header; }

cmd_trees() {
  local project="" q=""
  while (($#)); do
    case $1 in
      --project) project=$2; shift 2 ;;
      *) die "trees: unknown argument $1" ;;
    esac
  done
  local projects
  projects=$(api GET /projects)
  if [[ -n "$project" ]]; then
    local id
    id=$(jq -r --arg n "$project" '.projects[] | select(.name == $n) | .id' <<<"$projects" | head -1)
    [[ -n "$id" ]] || die "no project named '$project'"
    q="?projectId=$id"
  fi
  local roots
  roots=$(api GET "/roots$q")
  if ((json)); then echo "$roots"; return; fi
  jq -r --argjson p "$projects" '
    ($p.projects | map({(.id): .name}) | add // {}) as $names
    | .trees | sort_by(.lastActivityAt) | reverse[]
    | [.id, ($names[.projectId] // "-"), "\(.threadCount) nodes", .title] | @tsv' <<<"$roots"
}

cmd_nodes() {
  [[ $# == 1 ]] || die "usage: nodes <tree>"
  local id root_id threads
  id=$(resolve "$1")
  root_id=$(thread_row "$id" | jq -r .rootId)
  threads=$(api GET "/chats?rootId=$root_id&archived=true")
  if ((json)); then echo "$threads"; return; fi
  # `worked`: only time it built or discussed. A node at work now also counts since `.work.since`.
  jq -r 'def worked: if . == null then "-" else
      ((.ms + (if .since then ([now * 1000 - .since, 0] | max) else 0 end)) / 60000 | floor)
      | if . < 1 then "<1m" elif . < 60 then "\(.)m"
        else "\(. / 60 | floor)h \(. % 60 | tostring | if length < 2 then "0" + . else . end)m" end
    end;
    .chats | sort_by(.lastActivityAt) | reverse[]
    | [.id, (if .number then "#\(.number)" else "-" end), .nodeLabel // "-",
       (if .kind == "head" then "head" else .mode end),
       .status.kind, "worked=\(.work | worked)", "parent=\(.parentId // "-")", .title] | @tsv' <<<"$threads"
}

cmd_read() {
  local ref="" last=1
  while (($#)); do
    case $1 in
      --last) last=$2; shift 2 ;;
      *) ref=$1; shift ;;
    esac
  done
  [[ -n "$ref" ]] || die "usage: read <node> [--last N]"
  local id row entries
  id=$(resolve "$ref")
  row=$(thread_row "$id")
  # The newest page of rows, oldest first. Replies are the assistant rows that have text; a
  # reply of tool calls only is skipped.
  entries=$(api GET "/threads/$id/rows?limit=200")
  # shellcheck disable=SC2016 # a jq program; its `$n` is a jq variable
  local replies='[.rows[] | select(.kind == "assistant")
    | .parts | map(select(.type == "text").markdown) | join("\n") | select(length > 0)][-$n:]'
  if ((json)); then
    jq -c --argjson row "$row" --argjson n "$last" "{thread: \$row, replies: $replies}" <<<"$entries"
    return
  fi
  jq -r '"\(.shortId) \(.title)\nstatus: \(.status.kind)\(if .status.kind == "needs_you" then " (\(.status.cause))" else "" end)"' <<<"$row"
  jq -r --argjson n "$last" "$replies | .[] | \"---\\n\\(.)\"" <<<"$entries"
}

# busy <status kind>: the server still works on the node, its run is parked on an ask, a command it
# started still runs (waiting_on_command), or it has not started and waits for a sibling or a free
# place (waiting_on_sibling): it is not finished. A
# background run or a compaction shows as building or discussing (threadStatus). Kinds are
# THREAD_STATUS_PRECEDENCE in packages/shared/src/features/threads/thread-status.ts.
BUSY='^(completing|checking|checks_queued|waiting_on_node|waiting_on_parent|waiting_on_command|waiting_on_sibling|building|discussing|splitting|queued)$'
busy() { [[ "$1" =~ $BUSY ]]; }

cmd_wait() {
  local ref="" timeout=1800
  while (($#)); do
    case $1 in
      --timeout) timeout=$2; shift 2 ;;
      *) ref=$1; shift ;;
    esac
  done
  [[ -n "$ref" ]] || die "usage: wait <node> [--timeout SECS]"
  local id start status idle=0
  id=$(resolve "$ref")
  start=$SECONDS
  # Two idle polls in a row: a run that was just sent may not have started on the first one.
  while ((idle < 2)); do
    ((SECONDS - start < timeout)) || die "timed out after ${timeout}s; still $(thread_row "$id" | jq -r .status.kind)"
    status=$(thread_row "$id" | jq -r .status.kind)
    if busy "$status"; then idle=0; else idle=$((idle + 1)); fi
    ((idle < 2)) && sleep "${PI_CANOPY_POLL_SECS:-3}"
  done
  cmd_read "$id"
}

cmd_send() {
  local ref="" text="" when_busy=followUp force=0 wait=0
  while (($#)); do
    case $1 in
      --when-busy) when_busy=$2; shift 2 ;;
      --force) force=1; shift ;;
      --wait) wait=1; shift ;;
      *) if [[ -z "$ref" ]]; then ref=$1; else text=$1; fi; shift ;;
    esac
  done
  [[ -n "$ref" && -n "$text" ]] || die "usage: send <node> <text> [--when-busy followUp|steer|interrupt] [--force] [--wait]"
  [[ "$when_busy" =~ ^(followUp|steer|interrupt)$ ]] || die "--when-busy must be followUp, steer or interrupt"
  [[ "$when_busy" != interrupt || $force == 1 ]] || die "--when-busy interrupt stops the node's run; add --force"
  local id body out
  id=$(resolve "$ref")
  body=$(jq -nc --arg t "$text" --arg w "$when_busy" --arg r "cli-$(date +%s)-$$-$RANDOM" \
    '{requestId: $r, text: $t, whenBusy: $w}')
  out=$(api POST "/threads/$id/messages" "$body")
  if ((wait)); then cmd_wait "$id"; return; fi
  if ((json)); then echo "$out"; else echo "sent to $id"; fi
}

# print_cards: open Needs-you items on stdin (a JSON array), as text.
print_cards() {
  jq -r '.[] | .card as $c
    | "card \($c.id // $c.askId // $c.callId)\t\($c.kind)\t\(.node.title)",
      (if $c.kind == "approval" then "\($c.tool): \($c.reason)\n\($c.detail)"
       elif $c.kind == "ask" then $c.question
       elif $c.kind == "prompt" then [$c.prompt.title, $c.prompt.message // empty] | join("\n")
       elif $c.kind == "build" then "\($c.reason)\nrecommended: \($c.recommended // "none")"
       else $c.path end | split("\n")[] | "  \(.)"),
      (if $c.kind == "approval" then "approve | deny"
       elif $c.kind == "build" then $c.options | join(" | ")
       elif $c.kind != "prompt" then empty
       elif $c.prompt.kind == "select" then $c.prompt.options | map(.label) | join(" | ")
       elif $c.prompt.kind == "confirm" then "yes | no"
       else empty end | "  reply: \(.)")'
}

root_of() {
  local id
  id=$(resolve "$1")
  thread_row "$id" | jq -r .rootId
}

cmd_cards() {
  [[ $# == 1 ]] || die "usage: cards <tree>"
  local root_id open
  root_id=$(root_of "$1")
  open=$(api GET "/threads/$root_id/needs-you" | jq -c .open)
  if ((json)); then echo "$open"; else print_cards <<<"$open"; fi
}

cmd_answer() {
  local usage="usage: answer <tree> <card> <reply>... [--note TEXT]" note="" args=()
  while (($#)); do
    case $1 in
      --note) note=${2:-}; shift; shift || die "$usage" ;;
      *) args+=("$1"); shift ;;
    esac
  done
  ((${#args[@]} >= 3)) || die "$usage"
  [[ -z "${PI_CANOPY_HOST:-}" ]] || die "a canopy session cannot answer cards: they are the user's to answer"
  local root_id card kind path body replies
  root_id=$(root_of "${args[0]}")
  card=$(api GET "/threads/$root_id/needs-you" | jq -c --arg c "${args[1]}" \
    '.open[] | select((.card.id // .card.askId) == $c)')
  [[ -n "$card" ]] || die "no open card '${args[1]}' in this tree; list them with: cards"
  kind=$(jq -r '.card | if .kind == "prompt" then .prompt.kind else .kind end' <<<"$card")
  replies=$(jq -nc '$ARGS.positional' --args -- "${args[@]:2}")
  [[ "$kind" == select || ${#args[@]} == 3 ]] || die "a $kind card takes one reply; quote it"
  [[ -z "$note" || "$kind/${args[2]}" == approval/deny ]] || die "--note goes with deny on an approval"
  # shellcheck disable=SC2016 # a jq program
  body=$(jq -c --arg kind "$kind" --argjson replies "$replies" --arg note "$note" \
    --arg r "cli-$(date +%s)-$$-$RANDOM" '
    .card as $c | $replies[0] as $reply
    | if $kind == "ask" then {requestId: $r, askId: $c.askId, answer: $reply}
      else {requestId: $r, answer: (
        if $kind == "approval" and ($reply == "approve" or $reply == "deny") then
          {kind: "approval", approve: ($reply == "approve")}
          + (if $note == "" then {} else {note: $note} end)
        elif $kind == "approval" then error("reply approve or deny")
        elif $kind == "select" and ($replies - ($c.prompt.options | map(.label)) | length == 0) then
          {kind: "select", choices: $replies}
        elif $kind != "ask" and $replies == ["reject"] then {kind: "reject"}
        elif $kind == "select" then error("reply with one of its options, or reject")
        elif $kind == "confirm" and ($reply == "yes" or $reply == "no") then
          {kind: "confirm", value: ($reply == "yes")}
        elif $kind == "confirm" then error("reply yes, no or reject")
        elif $kind == "build" and any($c.options[]; . == $reply) then
          {kind: "build", choice: $reply}
          + (if $reply == "split" then {agents: $c.split.agents} else {} end)
          + (if $reply == "separate" then {sessions: $c.sessions} else {} end)
        elif $kind == "build" then error("reply with one of its options, or reject")
        else {kind: "text", text: $reply} end)}
      end' <<<"$card" 2>&1) || die "${body#jq: error (at *): }"
  if [[ "$kind" == ask ]]; then
    path="/threads/$(jq -r .node.threadId <<<"$card")/ask-answer"
  else
    path="/cards/${args[1]}/answer"
  fi
  body=$(api POST "$path" "$body")
  if ((json)); then echo "$body"; else echo "answered ${args[1]}"; fi
}

# snapshot <root>: {nodes: {id: {busy, key, line}}, open: [Needs-you items]}. `key` changes whenever
# the node ran, also when the run started and ended between two polls.
snapshot() {
  local chats needs
  chats=$(api GET "/chats?rootId=$1&archived=true") || return 1
  needs=$(api GET "/threads/$1/needs-you") || return 1
  # An idle node whose own children still work waits for their reports: it has not stopped either.
  jq -c --arg busy "$BUSY" --argjson needs "$needs" '
    ([.chats[] | select(.status.kind | test($busy)) | .parentId]) as $parents
    | {
    open: $needs.open,
    nodes: (.chats | map({(.id): {
      busy: ((.status.kind | test($busy))
        or (.status.kind == "idle" and (.id as $id | $parents | index($id) != null))),
      key: "\(.status.kind) \(.status.cause // "") \(.messageCount)",
      line: "\(.id)\t\(.status.kind)\(if .status.cause then " (\(.status.cause))" else "" end)\t\(.title)"
    }}) | add // {})}' <<<"$chats"
}

cmd_watch() {
  local ref="" timeout=1800 state=""
  while (($#)); do
    case $1 in
      --timeout) timeout=$2; shift 2 ;;
      --state) state=$2; shift 2 ;;
      *) ref=$1; shift ;;
    esac
  done
  [[ -n "$ref" ]] || die "usage: watch <tree> [--state FILE] [--timeout SECS]"
  local root_id start=$SECONDS before="" now news seen=0 failed=0
  root_id=$(root_of "$ref")
  [[ -z "$state" || ! -s "$state" ]] || before=$(jq -c . "$state") || die "$state is not a watch state"
  while :; do
    if now=$(snapshot "$root_id" 2>/dev/null) && [[ -n "$now" ]]; then
      failed=0
      # A first watch reports the cards that are open already, and the nodes that stop from now on.
      [[ -n "$before" ]] || before=$(jq -c '.open = []' <<<"$now")
      news=$(jq -c --argjson old "$before" '
        ($old.open | map(.card.key)) as $known
        | {nodes: [.nodes | to_entries[] | select(.value.busy | not)
             | select(.value.key != $old.nodes[.key].key) | .value.line],
           cards: [.open[] | select(.card.key as $k | $known | index($k) | not)],
           settled: ([.nodes[] | select(.busy)] | length == 0)}' <<<"$now")
      # Twice in a row: between two runs of a node with a message queued it looks finished.
      if jq -e '.settled or (.nodes + .cards | length > 0)' <<<"$news" >/dev/null; then
        seen=$((seen + 1))
      else
        seen=0
      fi
      ((seen < 2)) || break
    else
      # A server restart takes a moment; a dead server does not come back.
      failed=$((failed + 1))
      ((failed < 60)) || die "the server at $base has not answered for 60 tries"
    fi
    ((SECONDS - start < timeout)) || die "nothing new in ${timeout}s"
    sleep "${PI_CANOPY_POLL_SECS:-5}"
  done
  if [[ -n "$state" ]]; then
    printf '%s\n' "$now" >"$state.tmp.$$" && mv "$state.tmp.$$" "$state"
  fi
  if ((json)); then echo "$news"; return; fi
  jq -r '.nodes[] | "node \(.)"' <<<"$news"
  jq -c .cards <<<"$news" | print_cards
  jq -r 'if .settled then "settled: nothing in this tree is running" else empty end' <<<"$news"
}

while (($#)); do
  case $1 in
    --json) json=1; shift ;;
    --tree) [[ -n "${2:-}" ]] || die "--tree needs a tree"; tree=$2; shift 2 ;;
    *) break ;;
  esac
done
cmd=${1:-}
shift || true
case $cmd in
  trees) cmd_trees "$@" ;;
  nodes) cmd_nodes "$@" ;;
  read) cmd_read "$@" ;;
  send) cmd_send "$@" ;;
  wait) cmd_wait "$@" ;;
  watch) cmd_watch "$@" ;;
  cards) cmd_cards "$@" ;;
  answer) cmd_answer "$@" ;;
  *) sed -n '2,/^set -/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; [[ -z "$cmd" ]] || exit 1 ;;
esac
