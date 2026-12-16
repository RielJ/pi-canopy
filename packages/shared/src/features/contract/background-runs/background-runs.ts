import { z } from "zod";
import { TsSchema } from "../keys";
import { ThreadParamsSchema } from "../route";

/** What started a background run. `other` covers anything a harness extension adds. */
export const BackgroundRunKindSchema = z.enum(["plan", "review", "subagent", "other"]);
export type BackgroundRunKind = z.infer<typeof BackgroundRunKindSchema>;

export const BackgroundMemberStatusSchema = z.enum(["running", "done", "error"]);
export type BackgroundMemberStatus = z.infer<typeof BackgroundMemberStatusSchema>;

/** One member of a background run. Tokens and cost are null when the harness did not report them. */
export const BackgroundMemberSchema = z.object({
  /** `A`, `B`, … for planners and reviewers; the run's own key for a subagent. */
  key: z.string().min(1),
  label: z.string(),
  model: z.string(),
  thinking: z.string().optional(),
  /** The tool names the member may use. */
  tools: z.array(z.string()).optional(),
  status: BackgroundMemberStatusSchema,
  /** Why an `error` member failed, as the harness wrote it. */
  failure: z.string().optional(),
  followups: z.number().int().min(0),
  /** Input plus output tokens over every reply so far. Null: not reported. */
  tokens: z.number().int().min(0).nullable(),
  /** USD over every reply so far. Null: not reported. */
  cost: z.number().min(0).nullable(),
  /** ms since epoch: the member's first entry, else the run's start. */
  startedAt: TsSchema,
  /** ms since epoch: its last entry; with `status` not running, when it finished. */
  updatedAt: TsSchema,
  /** The last non-empty line of its reply so far, for the card row. */
  lastLine: z.string().optional(),
  hasOutput: z.boolean(),
});
export type BackgroundMember = z.infer<typeof BackgroundMemberSchema>;

/** A background run's card. Shown only when `backgroundWork` is on. */
export const BackgroundRunSchema = z.object({
  runId: z.string().min(1),
  kind: BackgroundRunKindSchema,
  task: z.string(),
  createdAt: TsSchema,
  members: z.array(BackgroundMemberSchema),
});
export type BackgroundRun = z.infer<typeof BackgroundRunSchema>;

/** A live run on its node's graph card ("plan 3/4"): its kind, and how many members finished. */
export const BackgroundRunBadgeSchema = z.object({
  runId: z.string().min(1),
  kind: BackgroundRunKindSchema,
  finished: z.number().int().min(0),
  total: z.number().int().positive(),
});
export type BackgroundRunBadge = z.infer<typeof BackgroundRunBadgeSchema>;

/** `GET /threads/:id/background-runs`, oldest first. */
export const ListBackgroundRunsResponseSchema = z.object({ runs: z.array(BackgroundRunSchema) });
export type ListBackgroundRunsResponse = z.infer<typeof ListBackgroundRunsResponseSchema>;

export const BackgroundMemberFileSchema = z.enum(["prompt", "output"]);
export type BackgroundMemberFile = z.infer<typeof BackgroundMemberFileSchema>;

export const BackgroundMemberParamsSchema = ThreadParamsSchema.extend({
  runId: z.string().min(1),
  key: z.string().min(1),
  file: BackgroundMemberFileSchema,
});
export type BackgroundMemberParams = z.infer<typeof BackgroundMemberParamsSchema>;

export const BackgroundMemberFileResponseSchema = z.object({
  /** Absent when the file does not exist yet (a running member has no output). */
  text: z.string().optional(),
  /** True when the server cut the file short. */
  truncated: z.boolean(),
});
export type BackgroundMemberFileResponse = z.infer<typeof BackgroundMemberFileResponseSchema>;

/** True while any member is still going: the card polls and the status line counts it. */
export function isRunLive(run: { members: readonly Pick<BackgroundMember, "status">[] }): boolean {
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
