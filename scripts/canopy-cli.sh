#!/usr/bin/env bash
# Talk to the local pi-canopy server from a terminal or a pi agent session, over the same HTTP API
# the web app uses. Needs curl and jq.
#
#   canopy-cli.sh trees [--project NAME]       roots, newest first
#   canopy-cli.sh nodes <tree>                 every node in a tree, and how long each has worked
#   canopy-cli.sh read <node> [--last N]       status and the last N assistant replies (default 1)
#   canopy-cli.sh send <node> <text> [--when-busy followUp|steer|interrupt] [--force] [--wait]
#   canopy-cli.sh wait <node> [--timeout SECS] waits until no run is active, then prints `read`
#
# <tree> and <node> take a thread ID or a URL copied from the web app (`/r/<root>` is the tree's
# HEAD, `/t/<thread>` that node). `--json` before the command prints raw JSON.
#
# No login: the first call mints a session the way `bun canopy pair` does and keeps its token in
# <dataDir>/cli-token (mode 0600). It is re-minted when the server rejects it. Revoke it with
# `sessions revoke --all`. <dataDir> is $PI_CANOPY_DATA_DIR or ~/.local/share/pi-canopy.
#
# It uses the contract routes: GET /roots, /chats, /threads/:id/header, /threads/:id/rows and
# POST /threads/:id/messages (packages/shared/src/features/**/*-routes.ts).
#
# `send` defaults to --when-busy followUp, so a busy node finishes its run first. `interrupt`
# stops the run and needs --force.
set -euo pipefail

data_dir="${PI_CANOPY_DATA_DIR:-$HOME/.local/share/pi-canopy}"
token_file="$data_dir/cli-token"
json=0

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

# resolve <ref>: prints the thread ID for an ID, a short ID, or a web app URL.
resolve() {
  local ref=$1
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
  api GET "/chats?archived=true" | jq -r --arg r "$ref" '.chats[] | select(.id == $r or .shortId == $r) | .id' | head -1 | grep . ||
    die "no node '$ref'"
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
    | [.id, (if .number then "#\(.number)" else "-" end),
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

# busy <status kind>: the server still works on the node, its run is parked on an ask, or it has not
# started and waits for a sibling or a free place (waiting_on_sibling): it is not finished. A
# background run or a compaction shows as building or discussing (threadStatus). Kinds are
# THREAD_STATUS_PRECEDENCE in packages/shared/src/features/threads/thread-status.ts.
busy() { [[ "$1" =~ ^(completing|checking|checks_queued|waiting_on_node|waiting_on_parent|waiting_on_sibling|building|discussing|splitting|queued)$ ]]; }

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
    ((idle < 2)) && sleep 3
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

[[ "${1:-}" == --json ]] && { json=1; shift; }
cmd=${1:-}
shift || true
case $cmd in
  trees) cmd_trees "$@" ;;
  nodes) cmd_nodes "$@" ;;
  read) cmd_read "$@" ;;
  send) cmd_send "$@" ;;
  wait) cmd_wait "$@" ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; [[ -z "$cmd" ]] || exit 1 ;;
esac
