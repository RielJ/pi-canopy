---
name: pi-durable
description: "Verified facts and gotchas for @earendil-works/pi-durable 1.6.0 as pi-canopy uses it. Use when writing or reviewing harness code: conversations, forks, documents, hooks (beforeRequest, afterTool, beforeTool, beforeCompact), tools, abort, credentials, or the M0 spike."
---

# Pi Durable 1.6.0 for pi-canopy

Pi Durable is experimental. pi-canopy pins `@earendil-works/pi-durable@1.6.0` and `@earendil-works/pi-ai@1.6.0`. Every fact here was checked against the published 1.6.0 package; `references/api-facts.md` holds the signatures and `dist/` line citations.

## Ground truth order

1. The installed `.d.ts` files in `node_modules/@earendil-works/pi-durable/dist/` (start at `harness/types.d.ts` and `types.d.ts`).
2. The package `README.md` (about 1,150 lines; read the section you need via its heading list).
3. This skill.

When a version bump lands, re-check every fact in `references/api-facts.md` against (1) before trusting it. 1.7.0 (checked 2026-12) adds no hooks. It only tags unions (tool parks, `Wrap`, `onYield`, `beforeCompact` results, `SignalState`, `CommitResult`), renames `submit(tx, …)` to `admit`, and fixes Windows bugs, so upgrading means migration work and gains no extension coverage. The README links `test/examples/*` and `docs/spec.md`; neither ships in the npm package, so treat claims that only cite them as unverified.

## Gotchas an agent gets wrong

- **Nothing is ever deleted.** There is no API to delete a conversation or entry. pi-canopy's Delete is a tombstone in `canopy.threads` plus worktree removal; the transcript stays in `harness.sqlite`.
- **`scanConversations` is on `Tx` and `Storage`, not on `Harness` or `Session`.** Call it inside `harness.commit(tx => …)` or on the storage object you opened. Its only filters are `ownerConversationId`, `ownerTaskId`, and `order`. There is no "forks of X" index; `ConversationRecord.parent` is readable per record only.
- **Custom documents are not in `conversation.watch()` views.** Views carry only `pi.agent`, `pi.live`, `pi.inbox`, `pi.provider`, `pi.usage`. Watch custom docs with `harness.watchDoc` / `observeDoc`.
- **pi-canopy thread metadata is a session-scoped doc family** (`canopy.threads`, keyed by thread id), so boot is one `scanDocuments({ scope: { kind: "session" }, … })`. Write the row in the same commit as the fork or create (via `init`). `scanDocuments` is on `Storage` only and returns records without values, so each row costs one more `storage.document(id, "current", ctx)` read. Use `scanSessionFamily` from `@/lib/durable`.
- **Every call takes a Chord `Context`**, which is imported from `@earendil-works/chord/context` (`BACKGROUND_CONTEXT`). pi-durable does not re-export it.
- **Fork policy `"initial"` copies nothing**: the fork gets the definition's `initial()`. `"current"` copies the parent's value at fork time; `"asOf"` (rewindable docs only) copies the value at the fork entry.
- **A fork gets a fresh provider session identity** (`pi.provider` is fork `"initial"`). Spike M0.4 measured it. On Codex the fork's first request misses the cache entirely, and setting `prompt_cache_key` in `beforeProviderRequest` does not help, because the `session-id` header and the WebSocket connection come from `sessionId`, not from the body. Writing the parent's `sessionId` into the fork's `ProviderDoc` in the fork's `init` gets the full hit. Anthropic forks hit the cache with no change, because Anthropic caches by prompt prefix.
- **Hooks cannot commit.** `HookApi` reads (`snapshot`, `entry`, `entries`) but has no `commit`. State a hook needs across requests must be derived from history or written by a tool or task.
- **`beforeRequest` gets no context-usage number and no model argument.** Derive usage from the newest assistant message's `usage`; read the window via the `Models` instance.
- **The pi extension adapter maps every pi event that has a pi-durable hook.** `features/extensions/adapter/adapt.ts` documents the mapping table. Before saying an extension event "can't run", check `GenerationHooks`, `ToolHooks` and `CompactionHooks` in `harness/types.d.ts`.
- **`beforeCompact` does not pick the cut.** Durable selects it from `keepRecentTokens`; the hook only returns `{ summary }` or `{ decline: true }`.
- **No read-only or search tools ship.** `CodingTools` is read, write, edit, bash. pi-canopy writes its own git-backed read/ls/grep and the argv `run` tool.
- **Built-in tools need an `env` factory** in `HarnessOptions`; `agent.cwd` alone does nothing.
- **`ToolExecutionApi` has no `entries()`.** A recall tool reads history through `api.commit(tx => tx.scanEntries(…) / tx.entry(…))` or a host closure over `Conversation.entries()`.
- **Credentials:** pi-ai never touches `~/.pi/agent/auth.json`. Pass a `CredentialStore` to `createModels({ credentials })`. pi-canopy's store locks `auth.json` with `proper-lockfile` (30 s stale, same as the pi CLI's `AuthStorage`) and re-reads inside the lock. Refresh happens inside `models.getAuth` under `credentials.modify`.
- **The model's context window comes from `models.getModel(provider, id).contextWindow`.** `CompactionSettings` has no `contextWindow`; pi-canopy caps it by wrapping `Models`.

## M0 spike checklist

The spike proves these before M1 builds on them. Record each result, with the command and output, in `.pi/plans/pi-canopy-spec.md` §11.

- [x] Harness boots on `openNodeSqliteStorage` with the pi-canopy `CredentialStore`; one real request succeeds. (M0.1 used a fake provider. M0.4 made real requests on `anthropic/claude-opus-5-5` and `openai-codex/gpt-6-luna`.)
- [x] `fork()` with `init` writes the `canopy.threads` row in the creating commit.
- [x] `scanDocuments` over the session family lists every thread at boot. (One scan lists them, plus one value read per row.)
- [x] `afterTool` `details` is persisted on the stored tool-result entry, at `model[0].details`.
- [x] A `write` submission carrying `edits` (`ContextEdit` replace) commits mid-run and the next request uses it.
- [x] Fork cache key: compare `cacheRead` on a forked ~50k-token conversation with and without the parent's key, on Codex and Anthropic. (M0.4: Codex needs the parent's `sessionId` copied in `init`; Anthropic needs nothing.)
- [x] Kill the server mid-tool-call; `Harness.open` + `resume()` finishes the run.
- [x] `beforeCompact` `{ summary }` is placed with no model call.
- [x] `beforeTool` `{ block }` reaches the model as the tool result.

The offline proofs are in `packages/server/src/lib/durable/m0-spike.test.ts`. The live proofs are in `m0-live.test.ts` next to it, which runs only with `PI_CANOPY_LIVE=1`. The results tables are in spec §11 "Spike results".
