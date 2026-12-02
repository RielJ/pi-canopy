# Vendored: @sting8k/pi-vcc 0.12.1

The extractive compaction core of pi-vcc, the pi CLI extension that replaces an LLM compaction summary with one built from the transcript. pi-canopy calls it from a Durable `beforeCompact` hook (`../../compaction/`).

License: MIT, copyright sting8k. The license text is in `LICENSE`.

## Files

Copied flat from `src/`. Each file starts with an SPDX header that names its upstream path.

| File                                                                                                                                                                                                                                         | Upstream                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `summarize.ts`, `rank.ts`, `brief.ts`, `format.ts`, `build-sections.ts`, `normalize.ts`, `filter-noise.ts`, `sanitize.ts`, `content.ts`, `tool-args.ts`, `skill-collapse.ts`, `token-estimate.ts`, `user-messages.ts`, `tracked-commands.ts` | `src/core/*.ts` (`user-messages.ts` and `tracked-commands.ts` are `src/extract/*.ts`) |
| `commits.ts`, `files.ts`                                                                                                                                                                                                                     | `src/extract/*.ts`                                                                    |
| `sections.ts`, `types.ts`                                                                                                                                                                                                                    | `src/*.ts`                                                                            |

Not copied: the pi hooks (`src/hooks/*`), session-file I/O, `buildOwnCut` and `smartKeepTail` (Durable picks the cut), settings, and pi-vcc's own recall tool (pi-canopy has `recall`).

## Changes from upstream

- Imports point at the flat sibling files.
- `types.ts`: dropped an unused `Message` import.
- `sanitize.ts`: an `oxlint-disable no-control-regex` comment; the control-byte regexes are intended.
- Non-null assertions (`!`) on indexed reads that upstream compiles without `noUncheckedIndexedAccess`. Behaviour is unchanged.
- `format.ts`: `RECALL_NOTE` names pi-canopy's `recall` tool and its `#N` entry refs instead of `vcc_recall`.
- Formatted with `oxfmt`.

## Updating

Copy the same files from the new version, then reapply the changes above. `tsc` lists every missing `!`.
