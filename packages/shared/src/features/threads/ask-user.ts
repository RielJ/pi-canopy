/**
 * The arguments of the `ask_user` tool (spec §12.3), shared so the server validates a call with the
 * same schema the web parses the stored `details` with.
 *
 * Two shapes:
 * - legacy `{ question }`: one free-text question. Old transcripts hold this shape.
 * - `{ questions }`: the same shape as the pi CLI's `ask_user_question`
 *   (npm `@juicesharp/rpiv-ask-user-question`): 1–4 questions, each with a short header and 2–4
 *   options. The user can always type their own answer instead, so the labels that tool reserves
 *   for its own rows ("Other", "Type something.", "Next") are refused here as well.
 *
 * The model sees one object schema with both fields optional (providers want a top-level object,
 * not `anyOf`); parsing requires exactly one of them.
 */
import { z } from "zod";

/** `ask_user` is canopy's name; `ask_user_question` is the pi CLI's, for skills that name it. */
export const ASK_USER_TOOL_NAMES = ["ask_user", "ask_user_question"] as const;
export type AskUserToolName = (typeof ASK_USER_TOOL_NAMES)[number];

export function isAskUserToolName(name: string): name is AskUserToolName {
  return ASK_USER_TOOL_NAMES.some((each) => each === name);
}

export const ASK_USER_MAX_QUESTIONS = 4;
export const ASK_USER_MIN_OPTIONS = 2;
export const ASK_USER_MAX_OPTIONS = 4;
export const ASK_USER_MAX_HEADER = 16;
export const ASK_USER_MAX_LABEL = 60;
/** The labels `ask_user_question` reserves for its own rows; compared ignoring case. */
export const ASK_USER_RESERVED_LABELS = ["Other", "Type something.", "Next"] as const;

const RESERVED = new Set(ASK_USER_RESERVED_LABELS.map((label) => label.toLowerCase()));

const AskUserOptionSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, "An option label cannot be empty.")
    .max(
      ASK_USER_MAX_LABEL,
      `An option label has at most ${ASK_USER_MAX_LABEL} characters. Keep it to 1-5 words.`,
    )
    .refine((label) => !RESERVED.has(label.toLowerCase()), {
      message:
        `Option label is reserved (${ASK_USER_RESERVED_LABELS.join(", ")}). ` +
        "Do not add an 'other' option: the user can always type their own answer.",
    })
    .describe(
      `MAX ${ASK_USER_MAX_LABEL} CHARACTERS. The text on the answer button: 1-5 words. ` +
        'End the recommended option\'s label with " (Recommended)" and list it first.',
    ),
  description: z
    .string()
    .trim()
    .describe("What choosing this option means or leads to: the trade-off in one sentence."),
});

const AskUserQuestionSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(1, "A question cannot be empty.")
      .describe("The complete question, ending with a question mark."),
    header: z
      .string()
      .trim()
      .min(1, "A question needs a header.")
      .max(
        ASK_USER_MAX_HEADER,
        `A header has at most ${ASK_USER_MAX_HEADER} characters, such as "Auth method".`,
      )
      .describe(
        `MAX ${ASK_USER_MAX_HEADER} CHARACTERS. A short tag shown above the question, such as "Library".`,
      ),
    options: z
      .array(AskUserOptionSchema)
      .min(
        ASK_USER_MIN_OPTIONS,
        `Each question needs ${ASK_USER_MIN_OPTIONS}-${ASK_USER_MAX_OPTIONS} options.`,
      )
      .max(
        ASK_USER_MAX_OPTIONS,
        `Each question needs ${ASK_USER_MIN_OPTIONS}-${ASK_USER_MAX_OPTIONS} options.`,
      )
      .describe(
        `${ASK_USER_MIN_OPTIONS}-${ASK_USER_MAX_OPTIONS} distinct choices, recommended first. ` +
          "Do not add an 'other' option: the user can always type their own answer.",
      ),
    multiSelect: z
      .boolean()
      .default(false)
      .describe("true when the user may pick several options."),
  })
  .superRefine((question, ctx) => {
    const seen = new Set<string>();
    for (const option of question.options) {
      if (seen.has(option.label)) {
        ctx.addIssue({
          code: "custom",
          path: ["options"],
          message: `Option labels must be unique within a question: "${option.label}" repeats.`,
        });
        return;
      }
      seen.add(option.label);
    }
  });

/** Thread-structure FR-E1: who answers a question. Absent reads as `user`. */
export const AskUserForSchema = z.enum(["parent", "user"]);
export type AskUserFor = z.infer<typeof AskUserForSchema>;

const AskUserInputSchema = z.strictObject({
  question: z
    .string()
    .trim()
    .min(1, "The question cannot be empty.")
    .optional()
    .describe("A single free-text question. Use `questions` instead when the answer is a choice."),
  questions: z
    .array(AskUserQuestionSchema)
    .min(1, `Pass 1-${ASK_USER_MAX_QUESTIONS} questions.`)
    .max(ASK_USER_MAX_QUESTIONS, `Pass 1-${ASK_USER_MAX_QUESTIONS} questions.`)
    .superRefine((questions, ctx) => {
      const seen = new Set<string>();
      for (const each of questions) {
        if (seen.has(each.question)) {
          ctx.addIssue({
            code: "custom",
            message: `Question text must be unique: "${each.question}" repeats.`,
          });
          return;
        }
        seen.add(each.question);
      }
    })
    .optional()
    .describe(`1-${ASK_USER_MAX_QUESTIONS} questions, each with answer options.`),
  for: AskUserForSchema.optional().describe(
    "Who answers (thread-structure FR-E1). parent: anything the handoff doc or the acceptance " +
      "bar covers. user (default): scope changes, acceptance-bar changes, credentials, actions " +
      "outside the repository, and every topic in your escalation notes.",
  ),
});

export type AskUserOption = z.output<typeof AskUserOptionSchema>;
export type AskUserQuestion = z.output<typeof AskUserQuestionSchema>;
/** A parsed call: the legacy free-text question, or the structured questions. */
export type AskUserArgs = ({ question: string } | { questions: AskUserQuestion[] }) & {
  for?: AskUserFor;
};

/**
 * Parses a call's arguments, or the `details` the tool stored (which hold the parsed arguments, so
 * they parse again unchanged). Exactly one of `question` and `questions` is required.
 */
export const AskUserArgsSchema = AskUserInputSchema.transform((input, ctx): AskUserArgs => {
  const routed = input.for === undefined ? {} : { for: input.for };
  if (input.questions !== undefined && input.question === undefined) {
    return { questions: input.questions, ...routed };
  }
  if (input.question !== undefined && input.questions === undefined) {
    return { question: input.question, ...routed };
  }
  ctx.addIssue({
    code: "custom",
    message: "Pass `questions` (with options) or a single `question`, not both and not neither.",
  });
  return z.NEVER;
});
