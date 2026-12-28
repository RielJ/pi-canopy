import { z } from "zod";
import { HarnessIdSchema } from "../harness";
import { ThreadIdSchema } from "../keys";
import {
  ArchivedAncestorSchema,
  ClosedTreeViewSchema,
  ThreadSummarySchema,
} from "./thread-summary";

/** One row of the Chats page. */
export const ChatRowSchema = ThreadSummarySchema.extend({
  harness: HarnessIdSchema,
  /** User and assistant messages. */
  messageCount: z.number().int().min(0),
  /** The nodes it waits on, then the ones it builds on. Absent when there are none. */
  continues: z.array(ThreadIdSchema).min(1).optional(),
  archivedAncestor: ArchivedAncestorSchema.optional(),
  closed: ClosedTreeViewSchema.optional(),
});
export type ChatRow = z.infer<typeof ChatRowSchema>;
