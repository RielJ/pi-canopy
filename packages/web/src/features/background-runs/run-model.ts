import type {
  BackgroundMemberStatus,
  BackgroundMember,
  BackgroundRun,
  BackgroundRunKind,
} from "@pi-canopy/shared/contract/background-runs/background-runs";
import { money } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { formatTokens } from "@/features/chat/transcript/transcript-model";

/** The tool that starts a run of this kind, as the agent called it. */
const TOOL_OF_KIND = {
  plan: "plan_multi",
  review: "review_multi",
  subagent: "subagent",
  other: "other",
} as const satisfies Record<BackgroundRunKind, string>;

export function runToolName(run: { kind: BackgroundRunKind }): string {
  return TOOL_OF_KIND[run.kind];
}

export const STATUS_WORD: Record<BackgroundMemberStatus, string> = {
  running: "running",
  done: "done",
  error: "failed",
};

export type MemberCounts = Record<BackgroundMemberStatus, number>;

export function memberCounts(run: BackgroundRun): MemberCounts {
  const counts: MemberCounts = { running: 0, done: 0, error: 0 };
  for (const member of run.members) counts[member.status] += 1;
  return counts;
}

/** "2 done · 1 running · 1 failed", leaving out the zeros; "no members yet" for none. */
export function runSummary(run: BackgroundRun): string {
  const counts = memberCounts(run);
  const parts = (["done", "running", "error"] as const)
    .filter((status) => counts[status] > 0)
    .map((status) => `${counts[status]} ${STATUS_WORD[status]}`);
  return parts.length === 0 ? "no members yet" : parts.join(" · ");
}

/** The model id without its provider: `anthropic/claude-opus-5-5` reads `claude-opus-5-5`. */
export function shortModel(model: string): string {
  return model.slice(model.lastIndexOf("/") + 1) || model;
}

/** "1/4": members finished (done or failed) out of all. */
export function runProgress(run: BackgroundRun): string {
  const counts = memberCounts(run);
  return `${counts.done + counts.error}/${run.members.length}`;
}

/** How long the member has run: until now while running, else until its last entry. */
export function memberElapsed(member: BackgroundMember, now: number): number {
  const end = member.status === "running" ? now : member.updatedAt;
  return Math.max(0, end - member.startedAt);
}

/** From the run's start to its last member's end, or to now while one still runs. */
export function runElapsed(run: BackgroundRun, now: number): number {
  if (run.members.some((member) => member.status === "running")) {
    return Math.max(0, now - run.createdAt);
  }
  const end = Math.max(run.createdAt, ...run.members.map((member) => member.updatedAt));
  return end - run.createdAt;
}

/** A member's tokens and cost for a row; a dash where the harness reported none. */
export function memberUsage(member: Pick<BackgroundMember, "tokens" | "cost">): {
  tokens: string;
  cost: string;
} {
  return {
    tokens: member.tokens === null ? "–" : formatTokens(member.tokens),
    cost: member.cost === null ? "–" : money(member.cost),
  };
}

export function runCost(run: BackgroundRun): number {
  return run.members.reduce((sum, member) => sum + (member.cost ?? 0), 0);
}

/** The task's first non-empty line: the card header has room for one. */
export function taskLine(task: string): string {
  return (
    task
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  );
}
