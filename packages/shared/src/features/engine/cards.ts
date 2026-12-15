/**
 * Cards (option1-rewrite.md, "Cards (D3)"): a question a pi session is waiting on, from an
 * extension dialog (`ctx.ui.select/confirm/input/editor`) or from canopy itself (a tool approval,
 * `ask_user`). The server stores the card before the session waits, then holds the session for
 * `holdUntil`. After the hold the session is parked: an extension's dialog gets `null` and the card
 * stays open, so a late answer still resumes the session with a new prompt. The user can always
 * reject a card.
 */
import { z } from "zod";
import { RequestIdSchema } from "../api/request-id";
import { ApprovalGrantSchema, ApprovalRequestSchema } from "../threads/approval";
import { AskUserArgsSchema } from "../threads/ask-user";

/** Card numbers count up per server, so a parked tool result can say "awaiting card #12". */
export const CardIdSchema = z.int().positive();
export type CardId = z.infer<typeof CardIdSchema>;

/** Who asked: an extension's dialog, or canopy's own tools. */
export const CardSourceSchema = z.enum(["canopy", "extension"]);
export type CardSource = z.infer<typeof CardSourceSchema>;

/** The most characters a card's title or message carries. */
export const CARD_TEXT_MAX = 4_000;
/** The most options a `select` card carries. */
export const CARD_MAX_OPTIONS = 100;

const CardText = z.string().max(CARD_TEXT_MAX);

/** What the card asks. `source` follows from the kind, so it is derived, never sent. */
export const CardPromptSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("select"),
    title: CardText,
    options: z.array(z.string().max(CARD_TEXT_MAX)).min(1).max(CARD_MAX_OPTIONS),
  }),
  z.object({ kind: z.literal("confirm"), title: CardText, message: CardText }),
  z.object({
    kind: z.literal("input"),
    title: CardText,
    placeholder: CardText.optional(),
  }),
  z.object({ kind: z.literal("editor"), title: CardText, prefill: z.string().optional() }),
  z.object({ kind: z.literal("approval"), request: ApprovalRequestSchema }),
  z.object({ kind: z.literal("ask_user"), args: AskUserArgsSchema }),
]);
export type CardPrompt = z.infer<typeof CardPromptSchema>;
export type CardKind = CardPrompt["kind"];

export function cardSource(kind: CardKind): CardSource {
  switch (kind) {
    case "select":
    case "confirm":
    case "input":
    case "editor":
      return "extension";
    case "approval":
    case "ask_user":
      return "canopy";
    default: {
      const unreachable: never = kind;
      throw new Error(`unknown card kind ${String(unreachable)}`);
    }
  }
}

/**
 * The user's answer. `reject` fits every card. An extension dialog receives it as its refusal value
 * (`undefined` for select/input/editor, `false` for confirm); an approval receives it as a denial.
 */
export const CardAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reject") }),
  z.object({ kind: z.literal("select"), choice: z.string() }),
  z.object({ kind: z.literal("confirm"), value: z.boolean() }),
  /** For `input` and `editor`. */
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("approval"),
    approve: z.boolean(),
    grant: ApprovalGrantSchema.optional(),
  }),
  /** One answer per question, in order; free text when the user typed their own. */
  z.object({ kind: z.literal("ask_user"), answers: z.array(z.string()).min(1) }),
]);
export type CardAnswer = z.infer<typeof CardAnswerSchema>;

/** Whether `answer` is a valid reply to `prompt`, including that a choice is one of its options. */
export function answerFits(prompt: CardPrompt, answer: CardAnswer): boolean {
  if (answer.kind === "reject") return true;
  switch (prompt.kind) {
    case "select":
      return answer.kind === "select" && prompt.options.includes(answer.choice);
    case "confirm":
      return answer.kind === "confirm";
    case "input":
    case "editor":
      return answer.kind === "text";
    case "approval":
      return answer.kind === "approval";
    case "ask_user": {
      if (answer.kind !== "ask_user") return false;
      const asked = "questions" in prompt.args ? prompt.args.questions.length : 1;
      return answer.answers.length === asked;
    }
    default: {
      const unreachable: never = prompt;
      throw new Error(`unknown card kind ${JSON.stringify(unreachable)}`);
    }
  }
}

/** Where the asking session lives: a Terminal tab or a tree node. */
export const CardOwnerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("terminal"), projectId: z.string().min(1), tabId: z.string().min(1) }),
  z.object({ type: z.literal("node"), treeId: z.string().min(1), nodeId: z.string().min(1) }),
]);
export type CardOwner = z.infer<typeof CardOwnerSchema>;

/**
 * `open`: waiting for the user, held or parked. `answered`: the user replied (a reject included).
 * `withdrawn`: the session went away first (closed, forked over, aborted by the user).
 */
export const CardStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("open") }),
  z.object({ state: z.literal("answered"), answer: CardAnswerSchema, answeredAt: z.int() }),
  z.object({ state: z.literal("withdrawn"), withdrawnAt: z.int() }),
]);
export type CardState = z.infer<typeof CardStateSchema>;

export const CardSchema = z
  .object({
    id: CardIdSchema,
    owner: CardOwnerSchema,
    source: CardSourceSchema,
    prompt: CardPromptSchema,
    status: CardStateSchema,
    createdAt: z.int(),
    /** Epoch ms the session stops waiting; after it the session is parked. Absent: no limit. */
    holdUntil: z.int().optional(),
  })
  .refine((card) => card.source === cardSource(card.prompt.kind), {
    message: "card source does not match its kind",
    path: ["source"],
  })
  .refine(
    (card) => card.status.state !== "answered" || answerFits(card.prompt, card.status.answer),
    {
      message: "the stored answer does not fit the card",
      path: ["status"],
    },
  );
export type Card = z.infer<typeof CardSchema>;

/** `:cardId` in a card route; path params arrive as strings. */
export const CardParamsSchema = z.object({ cardId: z.coerce.number().pipe(CardIdSchema) });
export type CardParams = z.infer<typeof CardParamsSchema>;

/** The open cards of a project's Terminal tabs, oldest first. */
export const ListCardsResponseSchema = z.object({ cards: z.array(CardSchema) });
export type ListCardsResponse = z.infer<typeof ListCardsResponseSchema>;

/** `POST` body that answers a card. Answering an answered card returns the stored answer. */
export const AnswerCardRequestSchema = z.object({
  requestId: RequestIdSchema,
  answer: CardAnswerSchema,
});
export type AnswerCardRequest = z.infer<typeof AnswerCardRequestSchema>;

export const AnswerCardResponseSchema = z.object({
  card: CardSchema,
  /** False when the session had already parked: the answer starts a resume prompt instead. */
  deliveredLive: z.boolean(),
});
export type AnswerCardResponse = z.infer<typeof AnswerCardResponseSchema>;
