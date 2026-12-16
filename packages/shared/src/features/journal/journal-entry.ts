import { z } from "zod";
import { ThreadIdSchema, TreeIdSchema, TsSchema } from "../keys";

/** One line of a tree's journal (P2, deferred: no screen reads it today). */
export const JournalEntryViewSchema = z.object({
  id: z.string().min(1),
  rootId: TreeIdSchema,
  nodeId: ThreadIdSchema.optional(),
  at: TsSchema,
  type: z.enum(["note", "decision", "contract", "commit", "failure", "ask", "reply"]),
  text: z.string(),
  files: z.array(z.string()).optional(),
});
export type JournalEntryView = z.infer<typeof JournalEntryViewSchema>;
