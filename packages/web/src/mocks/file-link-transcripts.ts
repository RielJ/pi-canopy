// @ts-nocheck CP3a-2d: convert to contract rows
import { assistantEntry, assistantMessage, threadView, userEntry } from "./thread-fixtures";

/**
 * A reply full of file paths for the dev mock (spec W10.7), modelled on a real summary: paths in
 * inline code are links to the file viewer, next to code that is not a path (`Meta.MapPart`,
 * `syntax::…`). It replaces `root-docs`, keeping that chat's first exchange as it was.
 */
const SUMMARY = `**Changed:**

- Standard library: \`crates/ship/std/01-core.sexp\` (\`Meta.MapPart\`, \`Meta.SetPart\`, \`Meta.Term.place\`), \`crates/ship/std/11-map.sexp:12-20\` (\`from_sorted_trusted\`, \`singleton\`, \`put_kv\`) and \`crates/ship/std/12-set.sexp#L4\` (\`union_right\`, \`Display\`/\`Inspect\`).
- Tests & task doc: added \`crates/ship/tests/language/maps/15-literals.sexp\` and claim \`syntax::map_and_set_literals_render_with_percent_braces_and_round_trip\` in \`crates/ship/tests/surface.rs\`; updated \`maps/02-words.sexp\` and \`tasks/questions/6df2-maps-and-sets.md\`.
- Web: \`packages/web/src/app/index.css\` and \`auth.ts\`; the barrel \`index.ts\` matches two files.

**Open caveats / Follow-ups:**

- Map pattern matching in \`match\` stays open in \`tasks/questions/6df2-maps-and-sets.md\`.
- \`crates/ship-lsp/tests/lsp.rs\` has two failures about the renamed \`apps/tasks/03-cli.sexp\`, unrelated to this change. The build log is \`logs/build.log\`; the old \`docs/removed.md\` is gone.
- The deploy key \`deploy/server.pem\` stays out of the repo.
- The new logo is \`assets/logo.png\`.`;

const USAGE = { input: 12_000, output: 2_900, cacheRead: 2_100_000, totalTokens: 2_114_900 };

/** Wire `thread.value`s to merge over `sampleTranscripts()` in the dev mock. */
export function fileLinkTranscripts(): Record<string, unknown> {
  return {
    "root-docs": threadView({
      entries: [
        userEntry(1, "The docs are out of date. Where do we start?"),
        assistantEntry(
          2,
          assistantMessage({
            content: [
              {
                type: "text",
                text: "Start with the README quick start; the API reference can wait.",
              },
            ],
            usage: USAGE,
          }),
        ),
        userEntry(3, "What changed in the ship crate for map and set literals?"),
        assistantEntry(
          4,
          assistantMessage({ content: [{ type: "text", text: SUMMARY }], usage: USAGE }),
        ),
      ],
    }),
  };
}
