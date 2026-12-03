---
name: context-economy-port
description: How pi-canopy ports condensed-milk, pi-vcc, caveman-milk, and the 200k window cap from the pi CLI onto Pi Durable hooks. Use when working on packages/server/src/features/context-economy, tool-result filters, masking, compaction, the recall tool, prompt sections, or prompt-cache behaviour.
---

# Context economy port

Goal: a pi-canopy thread costs about what the same conversation costs in the user's pi CLI setup. Decisions are recorded in `.pi/plans/pi-canopy-spec.md` (context economy section). Hook signatures and citations are in the `pi-durable` skill's `references/api-facts.md`.

## Mapping

| pi CLI piece | pi CLI hook | pi-canopy on Pi Durable | Milestone |
|---|---|---|---|
| 200k cap (`~/.pi/agent/models.json` `modelOverrides[...].contextWindow`) | merged model metadata | Wrap `Models` so `getModel()` returns the overridden `contextWindow` / `maxTokens` | M1 |
| Compaction trigger (`settings.json` `compaction.reserveTokens` 20000, `keepRecentTokens` 30000 for opus-5-5) | pi compaction | Harness `settings.compaction` + `modelOverrides`, read from the same file | M1 |
| condensed-milk bash filters | `tool_result` | `ToolHooks.afterTool`; raw text to the blob store | M1 |
| caveman-milk + condensed-milk explainer | `before_agent_start` | Constant `section()` entries in a `context-economy` extension | M1 |
| `cm_recall` | tool reading session JSONL | `recall`: masked ids, `[raw: sha256]` blobs, `#N` entries | M1 |
| `vcc_recall` | tool reading session JSONL | `vcc_recall`, same name, description and parameters; pi-vcc's recall core over `HookApi.entries()` (`#N` = entry id) | M3 |
| standing-rules (`~/.pi/agent/extensions/standing-rules`) | `context` block after each compaction | Same block appended to the pi-vcc summary in `beforeCompact`, from `HookApi.entries()` (forks include the parent's messages) | M3 |
| condensed-milk retroactive masking | `context` event, in-memory cutoff | `ContextEdit` `replace` entries committed when usage crosses 30/45/60% of the cap | M3 (spike-gated) |
| condensed-milk placeholder guard | `tool_call` block | `ToolHooks.beforeTool` returns `{ block }` | M3 |
| pi-vcc algorithmic compaction | `session_before_compact` | `CompactionHooks.beforeCompact` returns `{ summary }`; manual Summarize uses Durable's LLM summarizer | M3 |
| (pi-canopy only) | none | The user's latest summarized messages verbatim, 12k chars, after the standing rules; older ids listed for `vcc_recall`. pi-vcc's "User Messages" cuts each to one line, and a node that loses its newest instructions guesses (thread 5772). | M3 |

## Vendored sources

Pure modules are copied, not imported, into `packages/server/src/features/context-economy/vendor/`, each file keeping its MIT header plus a `source:` line naming package, version, and path:

- `@tomooshi/condensed-milk-pi@1.14.0`: `filters/*` (bash filters, `context-compress.ts`, `args-mask.ts`, `profiles.ts`, `recall.ts`, `text-metrics.ts`).
- `@sting8k/pi-vcc@0.12.1`: `src/core/*` and `src/extract/*`. `core/normalize.ts` imports `SessionMessageEntry` from pi-coding-agent (types only); replace it with an adapter over Durable `EntryRecord`.
- `@tomooshi/caveman-milk-pi@0.2.0`: the mode text from its `SKILL.md`.
- standing-rules (`~/dotfiles/pi/.pi/agent/extensions/standing-rules`): `rules.ts` and `inject.ts`, in `vendor/standing-rules/`. Its upstream tests run as `vendor/standing-rules/rules.test.ts`.

Local copies live under `~/.pi/agent/npm/node_modules/`. When bumping a vendored version, diff the upstream change and re-run the filter fixtures.

## Rules

- **Keep the cache prefix byte-stable.** Sections return constant text for a given mode. Masks change bytes only when the cutoff advances, and the cutoff is stored as `edits` entries so restarts, forks, and every client compute the same request.
- **Never mask failures.** A filter keeps every error line; condensed-milk's rule "filters never hide a failure" carries over unchanged.
- **Placeholders match the pi CLI format**: `[cm-masked bash|read|recall|arg #<10hex>] <cmd/path> (N lines, SIZE; recall returns it)`, id = `sha1(toolCallId \0 timestamp)[:10]`. Mask only when the placeholder is shorter than the original.
- **Reference files stay visible.** Port condensed-milk's protected basename and path lists.
- **Masking costs thinking blocks.** On Claude 5.x, editing earlier messages drops the model's earlier thinking after the edit point. Advance the cutoff rarely (thresholds plus a 32 KB minimum gain), never per turn.
- **Hooks are stateless.** `beforeRequest` and `afterTool` cannot commit. Threshold detection runs in a task or `afterRun`-style step that submits the `edits` write; the hook only reads.
- **Raw output goes to the blob store**: `<dataDir>/blobs/<sha256>` (zstd), referenced as `[raw: sha256]`. The `env` filter's raw output is never stored.
- **Config is read, not copied**: `~/.pi/agent/models.json`, `~/.pi/agent/settings.json`, `~/.config/condensed-milk.json`, `~/.pi/agent/pi-vcc-config.json`, then overrides from `~/.config/pi-canopy/config.json`.

## Done when

- A scripted-provider integration test shows a long bash output stored filtered, with the raw text recallable by id.
- A conversation crossing 60k tokens (30% of 200k) gets one `edits` entry, and the next two requests are byte-identical before the newest turn.
- Auto compaction at 180k produces a pi-vcc summary with no model call (`pi.usage` shows no compaction spend).
- `recall` finds a tool result that compaction summarized away.
