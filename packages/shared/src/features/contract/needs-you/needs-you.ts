import { z } from "zod";
import { DecisionCardSchema, GrantSchema } from "../cards/cards";
import { ThreadIdSchema, TsSchema } from "../keys";

/**
 * The node an item came from. `viaTitles`: the sub-heads between the viewed HEAD and the node,
 * outermost first, so the dock shows `run card › peek panel` (pi-kit NY-1).
 */
export const NeedsYouNodeSchema = z.object({
  threadId: ThreadIdSchema,
  title: z.string(),
  viaTitles: z.array(z.string()),
});
export type NeedsYouNode = z.infer<typeof NeedsYouNodeSchema>;

/**
 * An open ask from the subtree. The card is the one the node itself shows: a harness-native ask is
 * a prompt card like canopy's own (NY-1a), so there is no Needs-you card type. Answers go through
 * the card's own route and reach the node, never the HEAD (NY-3).
 */
export const OpenNeedsYouItemSchema = z.object({
  node: NeedsYouNodeSchema,
  askedAt: TsSchema,
  card: DecisionCardSchema,
});
export type OpenNeedsYouItem = z.infer<typeof OpenNeedsYouItemSchema>;

/**
 * An answered ask, drawn as a collapsed question-and-answer row at `askedAt` in the HEAD's chat
 * (NY-4). Expanded it shows the card's question and options beside the answer.
 */
export const AnsweredNeedsYouItemSchema = OpenNeedsYouItemSchema.extend({
  answer: z.object({
    /** The picked option, the typed text, or the decision word (`Approved`, `Denied`). */
    text: z.string(),
    answeredAt: TsSchema,
    /** Where it was answered: the asking node, the HEAD or a sub-head ("Answered by you, from HEAD"). */
    answeredFrom: ThreadIdSchema,
    /** A denial's optional reason (NY-2). */
    note: z.string().min(1).optional(),
    /** The grant an approval added ("Also approves every bash call…"). */
    grant: GrantSchema.optional(),
  }),
});
export type AnsweredNeedsYouItem = z.infer<typeof AnsweredNeedsYouItemSchema>;

/**
 * A HEAD's or sub-head's Needs-you: every ask for the user in its subtree. `open` is ordered by
 * `askedAt`; the dock groups it into one tab per asking node.
 */
export const NeedsYouViewSchema = z.object({
  open: z.array(OpenNeedsYouItemSchema),
  answered: z.array(AnsweredNeedsYouItemSchema),
});
export type NeedsYouView = z.infer<typeof NeedsYouViewSchema>;

/**
 * Thread topic: replaces the thread's Needs-you view. Sent after subscribe and whenever an ask in
 * the subtree opens or is answered anywhere (NY-6).
 */
export const ThreadNeedsYouMessageSchema = z.object({
  type: z.literal("thread.needsYou"),
  id: ThreadIdSchema,
  view: NeedsYouViewSchema,
});
export type ThreadNeedsYouMessage = z.infer<typeof ThreadNeedsYouMessageSchema>;
