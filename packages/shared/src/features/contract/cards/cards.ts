import { z } from "zod";
import { AskKindSchema } from "../../journal/journal";
import { KeySchema, TsSchema } from "../keys";

export const GRANTS = ["15m", "untilDone"] as const;
export const GrantSchema = z.enum(GRANTS);
export type Grant = z.infer<typeof GrantSchema>;

/** An agent's question to you, with options and free text. */
export const AskCardSchema = z.object({
  kind: z.literal("ask"),
  key: KeySchema,
  askId: z.string().min(1),
  question: z.string(),
  askKind: AskKindSchema,
  /** The node that answers now. */
  toTitle: z.string(),
});
export type AskCard = z.infer<typeof AskCardSchema>;

/** A tool call that waits for approval. */
export const ApprovalCardSchema = z.object({
  kind: z.literal("approval"),
  key: KeySchema,
  id: z.string().min(1),
  callId: z.string().min(1),
  tool: z.string().min(1),
  reason: z.string(),
  detail: z.string(),
  argv: z.array(z.string()).optional(),
  grants: z.array(GrantSchema),
});
export type ApprovalCard = z.infer<typeof ApprovalCardSchema>;

/** A select or input prompt from an extension or from canopy. */
export const PromptCardSchema = z.object({
  kind: z.literal("prompt"),
  key: KeySchema,
  id: z.number().int(),
  source: z.enum(["canopy", "extension"]),
  prompt: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("select"), title: z.string(), options: z.array(z.string()) }),
    z.object({ kind: z.literal("input"), title: z.string(), placeholder: z.string().optional() }),
  ]),
  createdAt: TsSchema,
});
export type PromptCard = z.infer<typeof PromptCardSchema>;

/** A read outside the repo: allow or deny. */
export const OutsideReadCardSchema = z.object({
  kind: z.literal("outsideRead"),
  key: KeySchema,
  callId: z.string().min(1),
  path: z.string().min(1),
  dir: z.string().min(1),
});
export type OutsideReadCard = z.infer<typeof OutsideReadCardSchema>;

/** One card waiting for the user, shown one at a time over the composer. */
export const DecisionCardSchema = z.discriminatedUnion("kind", [
  AskCardSchema,
  ApprovalCardSchema,
  PromptCardSchema,
  OutsideReadCardSchema,
]);
export type DecisionCard = z.infer<typeof DecisionCardSchema>;
