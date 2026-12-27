import { z } from "zod";
import { KeySchema, TsSchema } from "../keys";
import { NewSessionPlansSchema } from "./separate";
import { SplitAgentsSchema, SplitProposalSchema } from "./split";

/** Who an ask is about, set by the asker. `product`, `secret` and `permission` go to the user. */
export const ASK_KINDS = ["brief", "code", "product", "secret", "permission"] as const;
export const AskKindSchema = z.enum(ASK_KINDS);
export type AskKind = z.infer<typeof AskKindSchema>;

export const GRANTS = ["15m", "untilDone"] as const;
export const GrantSchema = z.enum(GRANTS);
export type Grant = z.infer<typeof GrantSchema>;

/** The id of a card the user answers through `answerCard`. The web never parses it. */
export const CardIdSchema = z.string().min(1);
export type CardId = z.infer<typeof CardIdSchema>;

/** An agent's question to you, with options and free text. */
export const AskCardSchema = z.object({
  kind: z.literal("ask"),
  key: KeySchema,
  askId: z.string().min(1),
  question: z.string(),
  askKind: AskKindSchema,
  /** The node that answers now. */
  toTitle: z.string(),
  /** The title of the node the question was meant for, when it went to the user instead. */
  meantFor: z.string().optional(),
});
export type AskCard = z.infer<typeof AskCardSchema>;

/** A tool call that waits for approval. */
export const ApprovalCardSchema = z.object({
  kind: z.literal("approval"),
  key: KeySchema,
  id: CardIdSchema,
  callId: z.string().min(1),
  tool: z.string().min(1),
  /** Why the guard asks, for the user. */
  reason: z.string(),
  /** The command or path the call acts on. */
  detail: z.string(),
  /** A `run` call's argv, so the user can save it to the project's allowlist. */
  argv: z.array(z.string()).optional(),
  /** Only on a read outside the worktree: the folders "Always allow" saves to the project. */
  readFolders: z.array(z.string().min(1)).optional(),
  /** The grants the user may pick on approve; empty for a one-off step. */
  grants: z.array(GrantSchema),
});
export type ApprovalCard = z.infer<typeof ApprovalCardSchema>;

/** The most characters a prompt's title or message carries. */
export const CARD_TEXT_MAX = 4_000;
/** The most characters the reason of a denial carries. */
export const DENY_NOTE_MAX = 2_000;
export const DenyNoteSchema = z.string().trim().min(1).max(DENY_NOTE_MAX);
/** The most options a `select` prompt carries. */
export const CARD_MAX_OPTIONS = 100;

const CardText = z.string().max(CARD_TEXT_MAX);

/** One option of a `select` prompt. Its label is what the answer carries. */
export const CardOptionSchema = z.object({
  label: CardText,
  description: CardText.min(1).optional(),
});
export type CardOption = z.infer<typeof CardOptionSchema>;

/**
 * What a prompt card asks. A harness's own dialogs and asks arrive in these shapes, so every
 * harness draws the same card (pi-kit NY-1a).
 */
export const CardPromptSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("select"),
    title: CardText,
    options: z.array(CardOptionSchema).min(1).max(CARD_MAX_OPTIONS),
    /** The user may pick several options. */
    multiSelect: z.boolean(),
  }),
  z.object({ kind: z.literal("confirm"), title: CardText, message: CardText }),
  z.object({ kind: z.literal("input"), title: CardText, placeholder: CardText.optional() }),
  z.object({ kind: z.literal("editor"), title: CardText, prefill: z.string().optional() }),
]);
export type CardPrompt = z.infer<typeof CardPromptSchema>;

/**
 * A select, confirm, input or editor prompt. `origin` says who asked: the agent's harness (an
 * extension's dialog, a native ask) or canopy itself.
 */
export const PromptCardSchema = z.object({
  kind: z.literal("prompt"),
  key: KeySchema,
  id: CardIdSchema,
  origin: z.enum(["harness", "canopy"]),
  prompt: CardPromptSchema,
  createdAt: TsSchema,
});
export type PromptCard = z.infer<typeof PromptCardSchema>;

/** How a session builds, as the Ready to build card offers it. */
export const BUILD_OPTIONS = ["separate", "split", "own_worktree", "project_folder"] as const;
export const BuildOptionSchema = z.enum(BUILD_OPTIONS);
export type BuildOption = z.infer<typeof BuildOptionSchema>;

/**
 * What happens to the project folder's uncommitted files when a worktree is cut (BU-8). `seen` is
 * the `version` of the list the user agreed to commit.
 */
export const UncommittedChoiceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("commit"),
    message: z.string().trim().min(1).max(2000),
    seen: z.string().min(1),
  }),
  z.object({ kind: z.literal("leave") }),
]);
export type UncommittedChoice = z.infer<typeof UncommittedChoiceSchema>;

/** Ready to build: the session wants to change files, and the user says where. */
export const BuildCardSchema = z.object({
  kind: z.literal("build"),
  key: KeySchema,
  id: CardIdSchema,
  /** Why the agent recommends its choice, in one line. */
  reason: CardText,
  /** In the order they are shown. */
  options: z.array(BuildOptionSchema).min(1),
  /** One of `options`; null when canopy advises against what the agent chose. */
  recommended: BuildOptionSchema.nullable(),
  /** Another open session that already changes files in the project folder. */
  folderUsedBy: z.string().nullable(),
  /** The agents to review; there exactly when `options` has `split`. */
  split: SplitProposalSchema.optional(),
  /** The sessions to review; there exactly when `options` has `separate`. */
  sessions: NewSessionPlansSchema.optional(),
  createdAt: TsSchema,
});
export type BuildCard = z.infer<typeof BuildCardSchema>;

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
  BuildCardSchema,
  OutsideReadCardSchema,
]);
export type DecisionCard = z.infer<typeof DecisionCardSchema>;

/** The cards `answerCard` answers: the ones with a `CardId`. */
export const AnswerableCardSchema = z.discriminatedUnion("kind", [
  ApprovalCardSchema,
  PromptCardSchema,
  BuildCardSchema,
]);
export type AnswerableCard = z.infer<typeof AnswerableCardSchema>;

export function isAnswerableCard(card: DecisionCard): card is AnswerableCard {
  return card.kind === "approval" || card.kind === "prompt" || card.kind === "build";
}

/**
 * The user's answer. `reject` fits every card: a prompt receives it as a refusal, an approval as
 * a denial.
 */
export const CardAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reject") }),
  /** The labels picked, in the card's order; several only on a `multiSelect` card. */
  z.object({
    kind: z.literal("select"),
    choices: z.array(z.string()).min(1).max(CARD_MAX_OPTIONS),
  }),
  z.object({ kind: z.literal("confirm"), value: z.boolean() }),
  /** For a `build` card; `reject` is "Not now". */
  z.object({
    kind: z.literal("build"),
    choice: BuildOptionSchema,
    /** Needed for a choice that cuts a worktree while the project folder has uncommitted files. */
    uncommitted: UncommittedChoiceSchema.optional(),
    /** Only with `split`, which needs them: the agents as the user left them. */
    agents: SplitAgentsSchema.optional(),
    /** Only with `split`: later splits of this session start without a card. */
    dontAskAgain: z.boolean().optional(),
    /** Only with `separate`, which needs them: the sessions as the user left them. */
    sessions: NewSessionPlansSchema.optional(),
  }),
  /** For `input` and `editor`. */
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("approval"),
    approve: z.boolean(),
    /** Only on an approval. */
    grant: GrantSchema.optional(),
    /** Only on an approval of a card with `readFolders`: the project allows them from now on. */
    always: z.boolean().optional(),
    /** Only on a denial: why, for the agent (pi-kit NY-2). */
    note: DenyNoteSchema.optional(),
  }),
]);
export type CardAnswer = z.infer<typeof CardAnswerSchema>;
