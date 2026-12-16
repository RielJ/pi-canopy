/**
 * The documents behind messages between pi-engine nodes, in the tree store: journal entries and
 * open asks, both scoped by the tree's root id. Entry ids carry the tool call's key, so a replayed
 * call finds its own entry and sends nothing twice.
 */
import { JournalEntrySchema } from "@pi-canopy/shared/journal/journal";
import { z } from "zod";
import { type DocKey, docKind } from "@/features/engine/ports/tree-store";

/** The tree journal on the tree store. Keyed by entry id. */
export const JournalDocs = docKind("canopy.journal", JournalEntrySchema);

export const OpenAskSchema = z.strictObject({
  askId: z.string().min(1),
  /** The asking node. */
  from: z.string().min(1),
  /** The node asked. */
  to: z.string().min(1),
  question: z.string().min(1),
  at: z.int().nonnegative(),
  answer: z
    .strictObject({ text: z.string().min(1), by: z.string().min(1), at: z.int().nonnegative() })
    .optional(),
});
export type OpenAsk = z.infer<typeof OpenAskSchema>;

/** An ask between nodes, open until the node asked replies. Keyed by ask id. */
export const AskDocs = docKind("canopy.ask", OpenAskSchema);

export function treeDoc(treeId: string, key: string): DocKey {
  return { scope: treeId, key };
}
