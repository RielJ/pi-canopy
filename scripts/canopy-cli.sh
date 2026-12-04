#!/usr/bin/env bash
# Talk to the local pi-canopy server from a terminal or a pi agent session, over the same HTTP API
# the web app uses. Needs curl and jq.
#
#   canopy-cli.sh trees [--project NAME]       roots, newest first
#   canopy-cli.sh nodes <tree>                 every node in a tree
#   canopy-cli.sh read <node> [--last N]       status and the last N assistant replies (default 1)
#   canopy-cli.sh send <node> <text> [--when-busy followUp|steer|interrupt] [--force] [--wait]
#   canopy-cli.sh wait <node> [--timeout SECS] waits until no run is active, then prints `read`
#
# <tree> and <node> take a thread ID, a URL copied from the web app (`/r/<root>` is the tree's
# HEAD, `/t/<thread>` that node), or `improve:<project name>`: the project's Improve HEAD, which
# takes new requests. Each request gets its own driver node under it; list them with
# `nodes improve:<project>`. `--json` before the command prints raw JSON.
#
# No login: the first call mints a session the way `pnpm canopy pair` does and keeps its token in
# <dataDir>/cli-token (mode 0600). It is re-minted when the server rejects it. Revoke it with
# `sessions revoke --all`. <dataDir> is $PI_CANOPY_DATA_DIR or ~/.local/share/pi-canopy.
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
  local server_dir="$data_dir/current/packages/server" url ott headers token
  [[ -d "$server_dir" ]] || die "no release at $data_dir/current. Run: just release"
  url=$(cd "$server_dir" && ./node_modules/.bin/tsx src/app/main.ts pair 2>/dev/null | tail -1)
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

# resolve <ref>: prints the thread ID for an ID, a short ID, a web app URL, or improve:<project>.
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
    elif [[ "$path" =~ ^/p/([^/]+)/improve ]]; then
      local project_id=${BASH_REMATCH[1]}
      api GET "/roots?projectId=$project_id" | jq -r '.roots[] | select(.system == "improve") | .id' | head -1 | grep . ||
        die "that project has no Improve tree"
      return
    else
      die "no node in '$ref': open the tree or node in the web app and copy that URL"
    fi
  fi
  if [[ "$ref" == improve:* ]]; then
    local name=${ref#improve:} project_id
    project_id=$(api GET /projects | jq -r --arg n "$name" '.projects[] | select(.name == $n) | .id' | head -1)
    [[ -n "$project_id" ]] || die "no project named '$name'"
    api GET "/roots?projectId=$project_id" | jq -r '.roots[] | select(.system == "improve") | .id' | head -1 | grep . ||
      die "project '$name' has no Improve tree"
    return
  fi
  api GET /threads | jq -r --arg r "$ref" '.threads[] | select(.id == $r or .shortId == $r) | .id' | head -1 | grep . ||
    die "no node '$ref'"
}

thread_row() { api GET /threads | jq -c --arg id "$1" '.threads[] | select(.id == $id)'; }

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
    | .roots | sort_by(.lastActivityAt) | reverse[]
    | [.id, ($names[.projectId] // "-"), (.system // "tree"), "\(.threadCount) nodes", .title] | @tsv' <<<"$roots"
}

cmd_nodes() {
  [[ $# == 1 ]] || die "usage: nodes <tree>"
  local id root_id threads
  id=$(resolve "$1")
  root_id=$(thread_row "$id" | jq -r .rootId)
  threads=$(api GET "/threads?rootId=$root_id")
  if ((json)); then echo "$threads"; return; fi
  jq -r '.threads | sort_by(.lastActivityAt) | reverse[]
    | [.id, (if .kind == "head" then "head" elif .driver.featureRootId then "driver" else .mode end),
       .status.kind, "parent=\(.parentId // "-")", .title] | @tsv' <<<"$threads"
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
  entries=$(api GET "/threads/$id/entries?order=descending&limit=200")
  if ((json)); then
    jq -c --argjson row "$row" --argjson n "$last" '{thread: $row,
      replies: [.items[] | select(.kind == "pi.assistant")][:$n] | reverse
        | map(.model[0].content | map(select(.type == "text").text) | join("\n"))}' <<<"$entries"
    return
  fi
  jq -r '"\(.shortId) \(.title)\nstatus: \(.status.kind)\(if .status.kind == "needs_you" then " (\(.status.reason // .status | tostring))" else "" end)"' <<<"$row"
  jq -r --argjson n "$last" '[.items[] | select(.kind == "pi.assistant")
      | .model[0].content | map(select(.type == "text").text) | join("\n") | select(length > 0)][:$n]
    | reverse[] | "---\n\(.)"' <<<"$entries"
}

busy() { [[ "$1" =~ ^(building|discussing|splitting|completing)$ ]]; }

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
