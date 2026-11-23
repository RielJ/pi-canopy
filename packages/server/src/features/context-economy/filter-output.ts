/**
 * Runs condensed-milk's command filters on one command's text output, then checks the result
 * keeps every failure line ("filters never hide a failure", context-economy-port skill).
 */
import { stripAnsi } from "./vendor/condensed-milk/ansi-strip";
import { dispatch, registerContentFallback } from "./vendor/condensed-milk/dispatch";
import { filterJsonOutput } from "./vendor/condensed-milk/json-schema";
// Each module registers its filters with dispatch when it loads.
import "./vendor/condensed-milk/build";
import "./vendor/condensed-milk/env";
import "./vendor/condensed-milk/file-ops";
import "./vendor/condensed-milk/git-diff";
import "./vendor/condensed-milk/git-log";
import "./vendor/condensed-milk/git-mutations";
import "./vendor/condensed-milk/git-status";
import "./vendor/condensed-milk/grep-grouping";
import "./vendor/condensed-milk/install";
import "./vendor/condensed-milk/linter";
import "./vendor/condensed-milk/log-dedup";
import "./vendor/condensed-milk/pytest";
import "./vendor/condensed-milk/python-traceback";
import "./vendor/condensed-milk/test-runners";
import "./vendor/condensed-milk/tree";
import "./vendor/condensed-milk/tsc";

// Upstream registers the JSON fallback in its extension entry (index.ts:374), not in a filter module.
registerContentFallback("json", filterJsonOutput);

/** Name used in details when only ANSI escapes were removed. */
export const ANSI_ONLY_FILTER = "ansi";

export type FilteredOutput =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "filtered";
      /** The text the model sees. */
      readonly output: string;
      /** The registered filter name, or `ANSI_ONLY_FILTER`. */
      readonly filter: string;
      /** The text before the filter, ANSI escapes removed; what the blob store keeps. */
      readonly raw: string;
      /** The filter hides secrets, so `raw` must never be stored. */
      readonly sensitive: boolean;
    };

/**
 * A line that reports a failure. Matched case-insensitively on whole words, so `ERROR_LOG=1`
 * or `errorless` do not count.
 */
const FAILURE_LINE =
  /\b(?:errors?|fail(?:s|ed|ure|ures|ing)?|fatal|panic(?:ked)?|exception|traceback|abort(?:ed)?)\b|✗|✘|ERR!/i;

/** Heading of the failure lines a filter dropped and the guard put back. */
export const RESTORED_FAILURES_HEADING = "[failure lines the filter dropped]";

/** Failure lines of `raw` that `output` does not contain, in order, each once. */
function droppedFailureLines(raw: string, output: string): string[] {
  const dropped = new Set<string>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || !FAILURE_LINE.test(trimmed)) continue;
    if (!output.includes(trimmed)) dropped.add(trimmed);
  }
  return [...dropped];
}

/**
 * Filter `text`, the output of `command`. `unchanged` when no filter applies or the result would
 * not be shorter. A non-sensitive result keeps every failure line of the input: lines the filter
 * dropped are appended under `RESTORED_FAILURES_HEADING`. A sensitive filter (env) skips that
 * step, since an appended line could carry a secret it masked.
 */
export function filterOutput(input: {
  readonly command: string;
  readonly text: string;
  readonly isError: boolean;
}): FilteredOutput {
  const { text } = input;
  if (text.length === 0) return { kind: "unchanged" };
  const stripped = stripAnsi(text);
  const result = dispatch(input.command, stripped, { isError: input.isError });
  if (result === null) {
    return stripped.length < text.length
      ? {
          kind: "filtered",
          output: stripped,
          filter: ANSI_ONLY_FILTER,
          raw: stripped,
          sensitive: false,
        }
      : { kind: "unchanged" };
  }
  const sensitive = result.sensitive === true;
  const dropped = sensitive ? [] : droppedFailureLines(stripped, result.output);
  const output =
    dropped.length === 0
      ? result.output
      : `${result.output}\n${RESTORED_FAILURES_HEADING}\n${dropped.join("\n")}`;
  if (output.length >= text.length) return { kind: "unchanged" };
  return {
    kind: "filtered",
    output,
    filter: result.filter ?? "unknown",
    raw: stripped,
    sensitive,
  };
}
