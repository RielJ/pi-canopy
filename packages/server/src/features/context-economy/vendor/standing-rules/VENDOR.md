# Vendored: standing-rules

Source: the user's pi extension at `~/dotfiles/pi/.pi/agent/extensions/standing-rules` (symlinked as `~/.pi/agent/extensions/standing-rules`). It is a local extension, not an npm package, so there is no version. Compare against the file's latest commit in the dotfiles repo.

| File            | Upstream                                                                    |
| --------------- | --------------------------------------------------------------------------- |
| `rules.ts`      | `rules.ts`: `extractRules`, the sentence-level rule detector                |
| `inject.ts`     | `inject.ts`: `findRuleSource`, `renderBlock` and the block text             |
| `rules.test.ts` | `test/rules.test.ts`, ported from `node:test` to vitest with the same cases |

Not copied: `index.ts`, the pi `context` hook that reads the session file. In pi-canopy, `../../compaction/user-words.ts` builds the block at each pi-vcc compaction from the authored user messages in `HookApi.entries()` and appends it to the summary.

## Changes from upstream

- `rules.ts`: a non-null assertion on `sentences[i]` for `noUncheckedIndexedAccess`.
- `inject.ts`: imports the `Message` type from `@earendil-works/pi-ai` instead of pi-coding-agent's `AgentMessage`, and exports `HEADER`.

## Why the block lives in the summary

pi adds the block to every request's context after a compaction. pi-canopy writes it into the compaction summary once instead, so each request's bytes stay the same and the prompt cache holds. The text the model sees is the same.
