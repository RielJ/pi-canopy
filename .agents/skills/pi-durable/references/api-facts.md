# Pi Durable 1.6.0 API facts

Paths are relative to `node_modules/@earendil-works/pi-durable/dist/` (`PD`) and `node_modules/@earendil-works/pi-ai/dist/` (`AI`). Line numbers are for 1.6.0. To re-check without installing:

```sh
cd "$(mktemp -d)" && npm pack @earendil-works/pi-durable@1.6.0 && tar xzf *.tgz
```

## Context (Chord)

- Every async Harness, Session, Conversation, Submission, and Storage call takes a Chord `Context` as an explicit argument, for example `Harness.open(storage, options, context)` (`PD/harness/harness.d.ts:20`), `Session.commit(change, context, options?)` (`PD/types.d.ts:1104`), and every `Storage` read (`PD/types.d.ts:1197-1232`). Hooks and tools receive one as their last parameter.
- `Context` and `BACKGROUND_CONTEXT` come only from `@earendil-works/chord/context` (`node_modules/@earendil-works/chord/dist/context/index.d.ts:9,15`). Neither `PD/index.d.ts` nor `AI/index.d.ts` re-exports them, so `@earendil-works/chord` must be a direct dependency, pinned to the version pi-durable depends on (1.6.0, `pi-durable/package.json` `dependencies`). `BACKGROUND_CONTEXT` never cancels and uses a no-op telemetry span (README "Quick Start").

## Documents

- `defineDoc` overloads for scopes `"session"`, `"conversation"`, `"task"`: `PD/documents.d.ts:9-19`. `defineDocFamily` has the same three scopes with a `seed`: `PD/documents.d.ts:21-31`.
- Conversation docs take `history: "latest" | "rewindable"` and `fork: "initial" | "current" | "asOf"` (`asOf` only when rewindable): `PD/types.d.ts:34-45`. Session docs take neither.
- Common options: `kind`, `version`, `initial()`, optional `migrate`, required `checkpointWhen`: `PD/types.d.ts:62-71`.
- `tx.doc(token)` for session docs needs no id: `PD/types.d.ts:997`. Family form `tx.doc(token, key, seed)`: `PD/types.d.ts:1000`.
- `tx.retireDoc(...)` overloads for every scope: `PD/types.d.ts:1003-1008`.
- Reads outside a commit: `harness.snapshot(token, [id], ctx)` (`PD/types.d.ts:1141-1142`), `harness.watchDoc` (`PD/types.d.ts:1061-1062`).
- `scanDocuments(query, limit, cursor, ctx)` exists only on `Storage` (`PD/types.d.ts:1232`). `Tx` (`PD/types.d.ts:941-1009`), `Session`, and `Harness` have no document scan. It returns `DocumentRecord`s (`PD/types.d.ts:735`), which carry `id`, `kind`, `key`, and scope but no value. Read each value with `Storage.document(id, "current", ctx)` (`PD/types.d.ts:1230`) or `harness.snapshot(token, key, ctx)`. Keep the `Storage` object you passed to `Harness.open`; pi-canopy's helper is `scanSessionFamily` in `packages/server/src/lib/durable/`.
- Fork copy logic: `PD/session/forks.js:19`. `"current"` docs throw if changed while the parent is being forked: `PD/session/transaction.js:865-869`.

## Conversations

- `ConversationRecord = { id, parent?: { conversationId, at }, owner?: { conversationId, taskId } }`: `PD/types.d.ts:420-432`.
- `Tx.scanConversations(query, limit, cursor?)`: `PD/types.d.ts:947`. `Storage.scanConversations(query, limit, cursor, ctx)`: `PD/types.d.ts:1197`. `ConversationQuery` = `ownerConversationId?`, `ownerTaskId?`, `order?`: `PD/types.d.ts:790-796`.
- `Tx.createConversation` / `forkConversation`: `PD/types.d.ts:961-967`. No delete exists anywhere in `dist`.
- `ConversationCreateOptions = { ownership, agent?, init? }`; `ConversationInit = (tx, conversationId) => void | Promise<void>`: `PD/harness/types.d.ts:577-583`.
- `conversation.fork(at, options, ctx)`: `PD/harness/types.d.ts:901`.
- `HarnessOptions.conversationCreated(tx, record)` runs in every creating or forking commit, after the built-in `pi.*` docs and before `agent` and `init`: `PD/harness/types.d.ts:745-749`.
- `conversation.configure(change: AgentChange, ctx)`: `PD/harness/types.d.ts:859`. `AgentChange` fields (`tools`, `modelTools`, `cwd`, `instructions`, `model`, `thinkingLevel`, `extensions`, `maxTurns`, `compaction`; `null` clears): `PD/harness/types.d.ts:528-548`.
- `ConversationView.docs` holds only `pi.agent`, `pi.live`, `pi.inbox`, `pi.provider`, `pi.usage`: `PD/harness/view.js:14-20`.

## Run state and abort

- `LiveState.run` is present exactly while busy: `PD/harness/live.d.ts:144-147`. `LiveState.runFailure` with `reason` in `model_error | no_model | aborted | reset | faulted | orphaned | interrupted | restart_limit | nothing_to_answer | turn_limit`: `PD/harness/live.d.ts:95-111,181`.
- `LiveDoc` is exported from the package root: `PD/index.d.ts:11`.
- `conversation.waitForIdle(ctx)`: `PD/harness/types.d.ts:911`.
- `conversation.abort(ctx, { background? })` withdraws queued inputs and aborts the ownership scope; background subtrees survive unless `background: true`: `PD/harness/types.d.ts:110-117,906`; implementation `PD/harness/scheduler.js:472-491`.

## Hooks

- `GenerationHooks.beforeRequest({ messages }, api, ctx) → { messages }`, for that request only: `PD/harness/types.d.ts:1011`.
- `GenerationHooks.beforeProviderRequest(...)` replaces the provider body for that request; check `request.model.api` first: `PD/harness/types.d.ts:1021`. It runs as pi-ai's `onPayload` (`PD/harness/generation.js:154`), so it can change only the body. On Codex the headers and the WebSocket connection are built from `sessionId` after it runs (`AI/api/openai-codex-responses.js:184-192`), so a body `prompt_cache_key` alone does not reuse another conversation's cache (spike M0.4).
- `ToolHooks.beforeTool(call, api, ctx) → { arguments?, block?, sleep? }`: `PD/harness/types.d.ts:1107`.
- `ToolHooks.afterTool(call, result, api, ctx) → ToolExecutionResult`, before the result is committed: `PD/harness/types.d.ts:1124`.
- `CompactionHooks.beforeCompact({ reason, entries, messages, firstKept, instructions? }, api, ctx) → { decline: true } | { summary }`: `PD/harness/types.d.ts:1133-1145`.
- Cut selection `selectCut(view, keepRecentTokens)` (`PD/harness/compaction.d.ts:46-52`, `PD/harness/compaction.js:229-253`). It walks back from the tail, summing estimated tokens per entry, until the total reaches `keepRecentTokens`. It then cuts at the first entry at or after that point whose contribution starts with a user or assistant message. It never cuts at a tool result. Durable estimates tokens at about 4 characters per token. This selection is not exported from the package root.
- `HookApi.entries(query, limit, cursor, ctx)`: `PD/harness/types.d.ts:1005`.

## Entries and context edits

- `EntryRecord` fields `model?`, `data?`, `head?`, `edits?`, `byTaskId?`: `PD/types.d.ts:446-460`.
- `ContextEdit = { target: EntryId } & ({ action: "omit" } | { action: "replace", messages })`: `PD/types.d.ts:434-445`.
- A `write` submission whose entry has `model`, `head`, or `edits` queues until the next boundary while the conversation is busy. A write of only `kind` and `data` is appended at once: `PD/harness/types.d.ts:864-866`. Spike M0.5 shows that a write submitted during a tool round is placed after that round's results, and the next request uses the replacement.
- Tool-result entries store `details` on the `ToolResultMessage` (`entry.model[0].details`). `entry.data` is only `{ diagnostics }`: `PD/entries.d.ts:16-18`, written by `appendToolResult` (`PD/harness/tool.js:1119-1138`).
- A `beforeTool` `{ block: reason }` becomes an error result with diagnostic `{ code: "blocked", message: "Tool call blocked: <reason>" }` (`PD/harness/tool.js:94`). The model sees it rendered as `<harness>\n[error] Tool call blocked: <reason>\n</harness>`.
- An interrupted tool that is not replay-safe (the default is `unsafe`, `PD/harness/types.d.ts:357`) gets the error result `Tool <name> was interrupted and may have partially run`, with code `interrupted` (`PD/harness/tool.js:164`).

## Tools

- `CodingTools` = read, write, edit, bash: `PD/tools/index.js:15-22`. Separate factories `createBashTool`, `createPowerShellTool`, `createEditTool`, `createReadTool`, `createWriteTool`: `PD/tools/index.d.ts:2-6`.
- `createBashTool({ prepare, commandPrefix })`: `PD/tools/bash.d.ts:22-36`.
- `ToolRegistration.outputLimits { maxBytes?, maxLines?, retain?: "head" | "tail" }`: `PD/harness/types.d.ts:382-386`.

## Credentials and models (pi-ai 1.6.0)

- `CredentialStore` (`read`, `list`, `modify`, `delete`) and `Credential = ApiKeyCredential | OAuthCredential`: `AI/auth/types.d.ts`.
- `createModels({ credentials, modelsStore?, authContext?, identity? })`: `AI/models.d.ts` (`CreateModelsOptions`).
- `models.getAuth(providerOrModel, overrides?)` refreshes expired OAuth under `credentials.modify`: `AI/models.d.ts:186-187`.
- `@earendil-works/pi-ai/oauth` exports types only; no public standalone refresh helper.
- `HarnessOptions.models: Models | (() => Models)`: `PD/harness/types.d.ts:727-731`.
- The pi CLI's `AuthStorage` (`pi-coding-agent/dist/core/auth-storage.js`) locks `auth.json` with `proper-lockfile`, 30 s stale. It is not exported from the package (`exports` has only `.` and `./rpc-entry`).

## Provider session identity (cache key)

- Durable passes `sessionId` from the conversation's `pi.provider` doc to every request: `PD/harness/generation.js:152`, `ensureProviderSessionId` in `PD/harness/provider.js:19-31`.
- `ProviderDoc` (`pi.provider`) = `{ sessionId: uuidv7() }` with fork policy `"initial"`, so each fork gets a fresh id: `PD/harness/provider.js:4-10`. It is exported from the root (`PD/index.d.ts:12`); a fork's `init` can set `(await tx.doc(ProviderDoc, id)).sessionId`.
- Codex uses `sessionId` for the body `prompt_cache_key` (`AI/api/openai-codex-responses.js:181-183,422`), the `session-id` and `x-client-request-id` headers (WebSocket `:1342-1343`, SSE `:1329-1331`), the cached WebSocket connection, and its `previous_response_id` continuation (`:1159-1190,1203-1207`). The default transport is `auto` (`:196`). When the cached socket is busy, pi-ai opens a temporary one with no continuation (`:938-946`).
- Direct Anthropic sends no session id: the affinity header needs `compat.sendSessionAffinityHeaders` (`AI/api/anthropic-messages.js:1001-1004`), and threads need `compat.supportsMessageThreads` (`:585`). Anthropic's cache hit depends only on the prompt prefix.

## Usage

- `AssistantMessage.usage` = `{ input, output, cacheRead, cacheWrite, totalTokens, cost }`: `AI/types.d.ts:292-320`.
- `pi.usage` doc = `{ models, tools }` per conversation: `PD/harness/usage.d.ts:6-12`. Session total: `harness.usage(ctx)`: `PD/harness/types.d.ts:965`.
