/**
 * Tree workflow C5a: an `ask` between nodes parks its tool call on a `canopy.node_ask` signal, as
 * the approval gate parks a call (`runs/approvals/approval-gate.ts`). The key is the open ask
 * itself, as JSON, so the ask tracker reads every open ask back from the task graph and a server
 * restart loses nothing. A hand-over to the parent re-parks on a new key (`stage: "parent"`), and
 * so does a timer that starts over (`round`): a timed-out wait expires its key.
 */
import { defineSignal } from "@earendil-works/pi-durable";
import { obj, oneOf, str } from "@earendil-works/pi-schema";
import { AskKindSchema } from "@pi-canopy/shared/journal/journal";
import { z } from "zod";

export const NODE_ASK_SIGNAL = "canopy.node_ask";

/** What wakes a parked ask: an answer, or the user's message cancelling it. */
export const NodeAskSignal = defineSignal({
  name: NODE_ASK_SIGNAL,
  version: 1,
  schema: obj({ kind: oneOf(["answer", "cancelled"]), from: str(), text: str() }),
});

/** The question as the key carries it: enough for the roster and the graph label. */
export const KEY_QUESTION_MAX = 300;

export const OpenAskKeySchema = z.strictObject({
  askId: z.string().min(1),
  /** The asking thread. */
  from: z.string().min(1),
  /** The node that answers now. */
  to: z.string().min(1),
  /** `parent`: the timeout (or a guard) handed the ask to `to`, the asker's parent. */
  stage: z.enum(["node", "parent"]),
  /** The node the ask went to first, after a hand-over; it may still answer. */
  via: z.string().min(1).optional(),
  /** How many times the timer started over while `to` waited on the user. */
  round: z.int().min(1).optional(),
  kind: AskKindSchema,
  question: z.string().max(KEY_QUESTION_MAX),
});
export type OpenAskKey = z.infer<typeof OpenAskKeySchema>;

export function nodeAskKey(key: OpenAskKey): string {
  return JSON.stringify(OpenAskKeySchema.parse(key));
}

/** The open ask a signal key holds; undefined for a key that is not one. */
export function parseNodeAskKey(key: string): OpenAskKey | undefined {
  try {
    const parsed = OpenAskKeySchema.safeParse(JSON.parse(key));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** What a parked `ask` call keeps: its key, and the deadline of a `node`-stage ask. */
export const AskCheckpointSchema = z.strictObject({
  key: OpenAskKeySchema,
  until: z.number().optional(),
});
export type AskCheckpoint = z.infer<typeof AskCheckpointSchema>;
