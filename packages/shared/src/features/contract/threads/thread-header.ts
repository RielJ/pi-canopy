import { z } from "zod";
import { GateViewSchema } from "../../gate/gate";
import { TagSchema } from "../../threads/tags";
import { TreeHarnessSchema } from "../harness";
import { ThreadIdSchema, TreeIdSchema } from "../keys";
import { GrowViewSchema } from "../grow/grow";
import {
  ArchivedAncestorSchema,
  ChainViewSchema,
  ClosedTreeViewSchema,
  ThreadSummarySchema,
} from "./thread-summary";

/** The chat top bar and the facts header actions need. */
export const ThreadHeaderSchema = ThreadSummarySchema.extend({
  /** Harness, archived, and what the harness can do. */
  tree: TreeHarnessSchema,
  baseShortSha: z.string().min(1).optional(),
  brief: z.string().optional(),
  suggestedTags: z.array(TagSchema),
  pulledFrom: z.array(ThreadIdSchema),
  dependsOn: z.array(ThreadIdSchema),
  archivedAncestor: ArchivedAncestorSchema.optional(),
  closed: ClosedTreeViewSchema.optional(),
  /** The latest code gate on `finish()`. Absent: none ran. */
  gate: GateViewSchema.optional(),
  chain: ChainViewSchema.optional(),
  /** On a driver: the feature root its first Launch created. */
  driverRootId: TreeIdSchema.optional(),
  taskId: z.string().min(1).optional(),
  /** On the improve HEAD (P1, deferred). */
  grow: GrowViewSchema.optional(),
});
export type ThreadHeader = z.infer<typeof ThreadHeaderSchema>;
