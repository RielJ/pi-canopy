/**
 * A pi node's side-panel stats from the usage ledger (option1-rewrite.md slice 36). A pi node has
 * no Durable conversation, so turns, working time, skills and todos are not measured here; the
 * context gauge, spend and tool counts come from the ledger's rows.
 */
import type { ThreadStats } from "@pi-canopy/shared/tree-metrics/thread-stats";
import type { UsageSummary } from "@/features/engine/usage/usage-ledger";
import { type ModelLimitsOf, NO_ACCESS, NO_SKILLS } from "./thread-stats";

export function piThreadStats({
  summary,
  limitsOf,
}: {
  readonly summary: UsageSummary;
  readonly limitsOf: ModelLimitsOf;
}): ThreadStats {
  const { last } = summary;
  return {
    context:
      last === undefined
        ? null
        : {
            tokens: last.input + last.output + last.cacheRead + last.cacheWrite,
            provider: last.provider,
            model: last.model,
            window: limitsOf(last).window,
            // pi compacts by its own settings, which the server does not read.
            compactAt: null,
          },
    usage: {
      requests: summary.requests,
      input: summary.input,
      output: summary.output,
      cacheRead: summary.cacheRead,
      cacheWrite: summary.cacheWrite,
      cost: summary.cost,
    },
    toolCalls: summary.toolCalls.map(({ name, count }) => ({ name, count })),
    turns: 0,
    workingMs: 0,
    lastRunAt: last?.at ?? null,
    owns: null,
    skills: NO_SKILLS,
    todos: null,
    access: NO_ACCESS,
  };
}
