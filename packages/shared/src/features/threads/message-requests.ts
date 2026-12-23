import { z } from "zod";
import { DenyNoteSchema } from "../cards/cards";
import { RequestIdSchema } from "../route";
import { ThreadIdSchema } from "../keys";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "./image-attachment";
import { ThreadModeSchema } from "./thread-fields";

/** Bodies of the routes that talk to a running thread: send, answer, approve, resolve. */

/** Longest answer to an ask card. */
export const MESSAGE_TEXT_MAX = 4_000;

/** How a message sent during an active run is delivered. */
export const WhenBusySchema = z.enum(["steer", "followUp", "interrupt"]);
export type WhenBusy = z.infer<typeof WhenBusySchema>;

export const SendMessageRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    /** Trimmed. May be empty when `images` is not. */
    text: z.string().trim().default(""),
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /**
     * How this message runs. Omitted: in the thread's mode. `discuss` on a build thread runs
     * read-only against its branch; the thread stays in build mode.
     */
    mode: ThreadModeSchema.optional(),
    /** The user confirmed starting a draft branch whose dependencies are not Done. */
    startAnyway: z.literal(true).optional(),
    /**
     * When a run is active: `steer` (also when absent) joins the run before its next step;
     * `followUp` starts a new turn after the run ends; `interrupt` stops the run, then sends this
     * as a new run under the same `requestId`. Ignored when the thread is idle.
     */
    whenBusy: WhenBusySchema.optional(),
  })
  .refine((b) => b.text.length > 0 || (b.images?.length ?? 0) > 0, {
    message: "A message needs text or at least one image",
    path: ["text"],
  });
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

/** How long an approval lasts: 15 minutes, or until the thread is done. */
export const ApprovalGrantSchema = z.enum(["15m", "untilDone"]);
export type ApprovalGrant = z.infer<typeof ApprovalGrantSchema>;

/** Approve or deny the approval card `cardId`. */
export const DecideApprovalRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    /** The `ApprovalCard.id`. */
    cardId: z.string().min(1),
    approve: z.boolean(),
    grant: ApprovalGrantSchema.optional(),
    allowAlways: z.boolean().optional(),
    /** Why a call is denied, for the agent. */
    note: DenyNoteSchema.optional(),
  })
  .refine((body) => !body.approve || body.note === undefined, {
    message: "Only a denial carries a reason",
    path: ["note"],
  })
  .refine((body) => body.approve || body.grant === undefined, {
    message: "A denial cannot carry a grant",
    path: ["grant"],
  })
  .refine((body) => body.approve || body.allowAlways !== true, {
    message: "A denial cannot save a command",
    path: ["allowAlways"],
  });
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequestSchema>;

/** Allow or deny reads in a folder outside the project. */
export const DecideOutsideReadRequestSchema = z.object({
  requestId: RequestIdSchema,
  dir: z.string().startsWith("/"),
  decision: z.enum(["allow", "deny"]),
});
export type DecideOutsideReadRequest = z.infer<typeof DecideOutsideReadRequestSchema>;

/** Answer the ask card `askId`. */
export const AnswerAskRequestSchema = z.object({
  requestId: RequestIdSchema,
  askId: z.string().min(1),
  answer: z.string().trim().min(1).max(MESSAGE_TEXT_MAX),
});
export type AnswerAskRequest = z.infer<typeof AnswerAskRequestSchema>;

/** The merge commit after the user resolved an integration conflict. */
export const ResolveIntegrationResponseSchema = z.object({ sha: z.string().min(1) });
export type ResolveIntegrationResponse = z.infer<typeof ResolveIntegrationResponseSchema>;

/** The thread the agent resolves the integration conflict in. */
export const AgentResolveIntegrationResponseSchema = z.object({ threadId: ThreadIdSchema });
export type AgentResolveIntegrationResponse = z.infer<typeof AgentResolveIntegrationResponseSchema>;
