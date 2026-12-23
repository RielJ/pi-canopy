/**
 * Whether an extension is useful in a canopy session (sessions spec EX-3, EX-4). The checks run in
 * the spec's order and the first that answers wins. An extension the checks cannot decide is
 * `unsure`: it stays on, and the reason says what was unclear.
 */
import type { SourceFacts } from "./source-facts";

export type FitCheck = "replaced" | "screen" | "tmux" | "same-tool" | "missing-tool";

export type Fit =
  | { readonly verdict: "fits" }
  | { readonly verdict: "off"; readonly check: FitCheck; readonly reason: string }
  | { readonly verdict: "unsure"; readonly reason: string };

const unsure = (reason: string): Fit => ({ verdict: "unsure", reason });

export function extensionFit({
  denied,
  facts,
  canopyTools,
}: {
  /** Why the deny lists leave it out, or undefined when none names it. */
  readonly denied: string | undefined;
  readonly facts: SourceFacts;
  readonly canopyTools: ReadonlySet<string>;
}): Fit {
  if (denied !== undefined) return { verdict: "off", check: "replaced", reason: denied };

  const { tools, agent, answers, screen, other, runsTmux, complete } = facts;
  const nothingElse = complete && !agent && !answers && !other;
  if (nothingElse && runsTmux) {
    return { verdict: "off", check: "tmux", reason: "Needs tmux, which sessions do not run in" };
  }
  if (nothingElse && screen) {
    return {
      verdict: "off",
      check: "screen",
      reason: "Only changes pi's terminal screen, which canopy does not show",
    };
  }

  const same = tools.names.find((name) => canopyTools.has(name));
  if (same !== undefined) {
    return {
      verdict: "off",
      check: "same-tool",
      reason: `Adds a tool named ${same}, which canopy already has`,
    };
  }

  if (!complete) return unsure("Some of its files could not be read");
  if (!tools.complete) return unsure("It names its tools while it runs");
  if (runsTmux) return unsure("Part of it needs tmux");
  if (agent) return { verdict: "fits" };
  if (screen) return unsure("Part of it only changes pi's terminal screen");
  if (answers || other) return { verdict: "fits" };
  return unsure("Its source does not show what it does");
}
