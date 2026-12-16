/**
 * Background runs a session started: `plan_multi`, `review_multi`, a headless `subagent`
 * (option1-rewrite.md S42b). The server reads them from the run dirs superpowers writes; the web
 * shows one card per run and a peek overlay per member.
 */
import { z } from "zod";

export const BackgroundMemberStatusSchema = z.enum(["running", "done", "error"]);
export type BackgroundMemberStatus = z.infer<typeof BackgroundMemberStatusSchema>;

export const BackgroundMemberViewSchema = z.object({
  /** `A`, `B`, … for planners and reviewers; the run's own key for a subagent. */
  key: z.string().min(1),
  label: z.string(),
  model: z.string(),
  thinking: z.string().optional(),
  /** The tool allowlist, comma-separated as the extension passed it. */
  tools: z.string().optional(),
  status: BackgroundMemberStatusSchema,
  /** Why an `error` member failed, as the extension wrote it, or "the process is gone". */
  failure: z.string().optional(),
  followups: z.int().nonnegative(),
  /** Input plus output tokens over every reply so far. */
  tokens: z.int().nonnegative(),
  /** USD over every reply so far. */
  cost: z.number().nonnegative(),
  /** ms since epoch: the member's first session entry, else the run's start. */
  startedAt: z.number(),
  /** ms since epoch: its last session entry; with `status` not running, when it finished. */
  updatedAt: z.number(),
  /** The last non-empty line of its reply so far, for the card row. */
  lastLine: z.string().optional(),
  hasOutput: z.boolean(),
  hasPrompt: z.boolean(),
});
export type BackgroundMemberView = z.infer<typeof BackgroundMemberViewSchema>;

export const BackgroundRunViewSchema = z.object({
  runId: z.string().min(1),
  /** `plan`, `review`, `subagent`, or whatever an extension wrote. */
  kind: z.string().min(1),
  task: z.string(),
  /** ms since epoch. */
  createdAt: z.number(),
  /** ms since epoch: the combined result reached the agent that started it. */
  deliveredAt: z.number().optional(),
  members: z.array(BackgroundMemberViewSchema),
});
export type BackgroundRunView = z.infer<typeof BackgroundRunViewSchema>;

/**
 * A live run on its node's graph card ("plan 3/4"): its kind, and how many members finished
 * (done or failed) out of all.
 */
export const BackgroundRunBadgeSchema = z.object({
  runId: z.string().min(1),
  kind: z.string().min(1),
  finished: z.int().min(0),
  total: z.int().positive(),
});
export type BackgroundRunBadge = z.infer<typeof BackgroundRunBadgeSchema>;

export const ListBackgroundRunsResponseSchema = z.object({
  /** Oldest first. */
  runs: z.array(BackgroundRunViewSchema),
});
export type ListBackgroundRunsResponse = z.infer<typeof ListBackgroundRunsResponseSchema>;

export const BackgroundMemberFileSchema = z.enum(["prompt", "output"]);
export type BackgroundMemberFile = z.infer<typeof BackgroundMemberFileSchema>;

export const BackgroundMemberParamsSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  key: z.string().min(1),
  file: BackgroundMemberFileSchema,
});

export const BackgroundMemberFileResponseSchema = z.object({
  /** Undefined when the file does not exist yet (a running member has no output). */
  text: z.string().optional(),
  /** True when only the first `MAX_MEMBER_FILE_BYTES` were sent. */
  truncated: z.boolean(),
});
export type BackgroundMemberFileResponse = z.infer<typeof BackgroundMemberFileResponseSchema>;

/** Output files past this are cut; a plan is rarely over 100 KB. */
export const MAX_MEMBER_FILE_BYTES = 512 * 1024;

/** True while any member is still going: the card polls and the status line counts it. */
export function isRunLive(run: BackgroundRunView): boolean {
  return run.members.some((m) => m.status === "running");
}

/**
 * A member's transcript streams on the sync `thread` topic under this id, so the peek overlay
 * renders it with the node transcript. `owner` is the thread id the run belongs to.
 */
const MEMBER_THREAD_PREFIX = "bgrun:";

export interface BackgroundMemberRef {
  owner: string;
  runId: string;
  key: string;
}

export function memberThreadId({ owner, runId, key }: BackgroundMemberRef): string {
  return `${MEMBER_THREAD_PREFIX}${[owner, runId, key].map(encodeURIComponent).join("/")}`;
}

/** The member a `bgrun:` thread id names; undefined for any other id. */
export function memberOfThread(threadId: string): BackgroundMemberRef | undefined {
  if (!threadId.startsWith(MEMBER_THREAD_PREFIX)) return undefined;
  const parts = threadId.slice(MEMBER_THREAD_PREFIX.length).split("/");
  if (parts.length !== 3) return undefined;
  let decoded: string[];
  try {
    decoded = parts.map(decodeURIComponent);
  } catch {
    return undefined;
  }
  const [owner, runId, key] = decoded;
  if (!owner || !runId || !key) return undefined;
  return { owner, runId, key };
}
