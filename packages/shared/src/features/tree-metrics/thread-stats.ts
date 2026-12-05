import { z } from "zod";
import { TodoItemSchema } from "../todos/todo";
import { UsageTotalsSchema } from "./tree-metrics";

const Count = z.int().min(0);

/**
 * The last model request's prompt size, the way pi's footer measures context (`input + output +
 * cacheRead + cacheWrite` of the last assistant message), and the model that served it.
 */
export const ThreadContextSchema = z.strictObject({
  tokens: Count,
  provider: z.string(),
  model: z.string(),
  /** The model's context window after Canopy's cap; null when the model is not in the catalog. */
  window: z.int().min(1).nullable(),
  /**
   * Where Durable starts an automatic compaction for this model: window − reserveTokens −
   * backgroundTokens. Null when compaction is off or the window is unknown.
   */
  compactAt: Count.nullable(),
});
export type ThreadContext = z.infer<typeof ThreadContextSchema>;

/** One tool name and how often this thread called it. */
export const ToolCallCountSchema = z.strictObject({
  name: z.string(),
  count: z.int().min(1),
});
export type ToolCallCount = z.infer<typeof ToolCallCountSchema>;

/**
 * The thread's skills (SP-11). `picked` are the thread's picks that load, with their `SKILL.md`
 * size; `read` are catalog skills whose `SKILL.md` the agent read with the read tool and that are
 * not picked; `missing` are picks gone from disk or switched off in settings.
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
 * - `shell`: `bash`, `write` and `edit` in the node's own worktree, under the Build guard (a push
 *   never runs; remote, worktree and branch changes and writes outside the worktree ask first). A
 *   Build node, or a Discuss node whose role edits (tree-roles FR-DE1).
 * - `allowlist`: the Discuss `run` tool. The repo's scripts (at the commit the thread reads) and the
 *   project's saved commands run at once; any other command waits for approval.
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

/**
 * `GET /threads/:id/stats` (chat side panel SP-5 to SP-8, SP-10, SP-11): one thread's own requests, not
 * its children's, and not the entries a fork inherited from its parent.
 */
export const ThreadStatsSchema = z.strictObject({
  /** Null before the thread's first model request. */
  context: ThreadContextSchema.nullable(),
  usage: UsageTotalsSchema,
  /** Largest count first; ties by name. */
  toolCalls: z.array(ToolCallCountSchema),
  turns: Count,
  /** Sum of each turn's span, from its start to its last model request (ms). */
  workingMs: Count,
  /** The newest model request (epoch ms); null before the first one. */
  lastRunAt: z.number().nullable(),
  /** The plan node's `owns` globs; null when the thread has no plan node or the node sets none. */
  owns: z.array(z.string()).nullable(),
  skills: ThreadSkillsViewSchema,
  /**
   * The list of the thread's latest valid `todo_write` call (SP-9), from its whole history; null
   * when it never made one. The panel prefers a newer call in its live transcript window.
   */
  todos: z.array(TodoItemSchema).nullable(),
  access: ThreadAccessSchema,
});
export type ThreadStats = z.infer<typeof ThreadStatsSchema>;
