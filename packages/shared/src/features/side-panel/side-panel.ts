import { z } from "zod";
import { TsSchema } from "../keys";

const Count = z.number().int().min(0);

/** One tool name and how often this thread called it. */
export const ToolCallCountSchema = z.strictObject({
  name: z.string(),
  count: z.number().int().min(1),
});
export type ToolCallCount = z.infer<typeof ToolCallCountSchema>;

/**
 * The thread's skills. `picked` are the thread's picks that load, with their `SKILL.md` size;
 * `read` are catalog skills the agent read and that are not picked; `missing` are picks gone from
 * disk or switched off in settings.
 */
export const ThreadSkillsViewSchema = z.strictObject({
  picked: z.array(z.strictObject({ name: z.string(), bytes: Count, runFirst: z.boolean() })),
  read: z.array(z.string()),
  missing: z.array(
    z.strictObject({ name: z.string(), reason: z.enum(["missing", "switched_off"]) }),
  ),
});
export type ThreadSkillsView = z.infer<typeof ThreadSkillsViewSchema>;

const Argv = z.array(z.string()).min(1);

/**
 * What the thread's agent may run, by the tools its next run gets:
 *
 * - `shell`: shell, write and edit in the node's own worktree, under the Build guard (a push never
 *   runs; remote, worktree and branch changes and writes outside the worktree ask first).
 * - `allowlist`: a `run` tool. The repo's scripts and the project's saved commands run at once; any
 *   other command waits for approval.
 * - `none`: no repository, so no command tool.
 */
export const ThreadAccessSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("shell"), run: z.enum(["build", "discuss"]) }),
  z.strictObject({
    kind: z.literal("allowlist"),
    /** One entry per script name, with the first argv that runs it. */
    repo: z.array(
      z.strictObject({
        name: z.string(),
        argv: Argv,
        /** `append`: the model may add arguments after `argv`. */
        extraArgs: z.enum(["none", "append", "paths"]),
      }),
    ),
    /** Saved with Always allow on an approval card; they take plain arguments, never options. */
    saved: z.array(Argv),
  }),
  z.strictObject({ kind: z.literal("none") }),
]);
export type ThreadAccess = z.infer<typeof ThreadAccessSchema>;

export const TODO_STATUSES = ["pending", "in_progress", "done"] as const;
export const TodoStatusSchema = z.enum(TODO_STATUSES);
export type TodoStatus = z.infer<typeof TodoStatusSchema>;

export const MAX_TODO_CONTENT_LENGTH = 200;

/** One item of the build node's checklist. */
export const TodoItemSchema = z.strictObject({
  content: z.string().trim().min(1).max(MAX_TODO_CONTENT_LENGTH),
  status: TodoStatusSchema,
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

/** The context gauge. Null on the overview before the first model request. */
export const ContextGaugeSchema = z.object({
  tokens: Count,
  /** Display string, provider included when the harness has one (Q14). */
  model: z.string(),
  /** Null when the harness does not know the model's window. */
  window: z.number().int().min(1).nullable(),
  /** Where the harness compacts on its own. Null: never, or unknown. */
  compactAt: Count.nullable(),
});
export type ContextGauge = z.infer<typeof ContextGaugeSchema>;

/**
 * Usage totals for one thread. `null` fields were not reported by the harness (US-2); `0` is a
 * real zero.
 */
export const UsageTotalsViewSchema = z.object({
  requests: Count,
  input: Count,
  output: Count,
  cacheRead: Count.nullable(),
  cacheWrite: Count.nullable(),
  /** USD. */
  cost: z.number().min(0).nullable(),
});
export type UsageTotalsView = z.infer<typeof UsageTotalsViewSchema>;

/** `GET /threads/:id/overview`: the Overview tab, Context & usage included. */
export const ThreadOverviewSchema = z.object({
  context: ContextGaugeSchema.nullable(),
  /** Null: the harness reports no usage at all. */
  usage: UsageTotalsViewSchema.nullable(),
  toolCalls: z.array(ToolCallCountSchema),
  turns: Count,
  workingMs: Count,
  lastRunAt: TsSchema.nullable(),
  owns: z.array(z.string()).nullable(),
  skills: ThreadSkillsViewSchema,
  todos: z.array(TodoItemSchema).nullable(),
  access: ThreadAccessSchema,
});
export type ThreadOverview = z.infer<typeof ThreadOverviewSchema>;

/** `GET /threads/:id/diff`: the patch only. Parsing it stays in the web. */
export const DiffViewSchema = z.object({ patch: z.string() });
export type DiffView = z.infer<typeof DiffViewSchema>;

/** `GET /threads/:id/files?path=`: a path the agent wrote, as written. */
export const FileQuerySchema = z.object({ path: z.string().min(1).max(1024) });
export type FileQuery = z.infer<typeof FileQuerySchema>;

/**
 * A file read from the thread's tool directory. Read-only.
 * - `path`: the resolved repo-relative path.
 * - `content`: UTF-8 text, cut at 512 KB (`truncated`); empty when `binary`.
 * - `size`: the file's full size in bytes.
 * - `image`: an image file up to 8 MiB, whole and base64, for a preview.
 * - `source`: where it was read from: the thread's `worktree`, the root's checkout (`repo`), the
 *   thread's `branch` after its worktree was removed, or `root` when that branch is gone too (the
 *   current version, not the thread's).
 */
export const FileViewSchema = z.object({
  path: z.string(),
  content: z.string(),
  truncated: z.boolean(),
  binary: z.boolean(),
  size: Count,
  image: z.object({ mimeType: z.string(), data: z.string() }).optional(),
  source: z.enum(["worktree", "repo", "branch", "root"]),
});
export type FileView = z.infer<typeof FileViewSchema>;
