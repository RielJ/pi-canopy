import { z } from "zod";
import { HarnessIdSchema } from "../harness";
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
  archivedAncestor: ArchivedAncestorSchema.optional(),
  closed: ClosedTreeViewSchema.optional(),
});
export type ChatRow = z.infer<typeof ChatRowSchema>;
