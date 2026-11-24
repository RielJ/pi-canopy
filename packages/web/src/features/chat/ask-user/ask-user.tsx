/**
 * Spec §12.3: in the default `ask_user` Needs-you mode the agent asks through the `ask_user({ question
 * })` tool (`server/src/features/runs/ask-user.ts`). The transcript draws that call as the question
 * itself, in body text, not as a collapsed tool row; the newest one the user has not answered yet
 * also points to the composer, where the answer goes.
 */
import { MessageCircleQuestionIcon } from "lucide-react";
import { createContext, use, useId } from "react";
import type {
  ToolCallPart,
  ToolResultMessage,
  TranscriptRow,
} from "../transcript/transcript-model";

/** The server's tool name (`ASK_USER_TOOL_NAME` in `server/src/features/runs/ask-user.ts`). */
export const ASK_USER_TOOL_NAME = "ask_user";

/** The call id of the question still waiting for an answer; undefined when there is none. */
export const OpenQuestionContext = createContext<string | undefined>(undefined);

/**
 * The newest `ask_user` call with no user message after it. Queued inputs have not reached the
 * agent yet, so they do not count as an answer.
 */
export function openQuestionId(rows: readonly TranscriptRow[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row === undefined) continue;
    if (row.kind === "user" || row.kind === "synthesis" || row.kind === "pulled") return undefined;
    if (row.kind !== "assistant") continue;
    const call = row.message.content.findLast(
      (part) => part.type === "toolCall" && part.name === ASK_USER_TOOL_NAME,
    );
    if (call?.type === "toolCall") return call.id;
  }
  return undefined;
}

/** The question from the call's arguments, else from the result's `details`; undefined if neither. */
export function askedQuestion(
  call: ToolCallPart,
  result: ToolResultMessage | undefined,
): string | undefined {
  const fromCall = call.arguments.question;
  if (typeof fromCall === "string" && fromCall.trim() !== "") return fromCall.trim();
  const details: unknown = result?.details;
  if (typeof details === "object" && details !== null && "question" in details) {
    const fromResult = details.question;
    if (typeof fromResult === "string" && fromResult.trim() !== "") return fromResult.trim();
  }
  return undefined;
}

export function AskUserQuestion({ callId, question }: { callId: string; question: string }) {
  const labelId = useId();
  const open = use(OpenQuestionContext) === callId;
  return (
    <section
      aria-labelledby={labelId}
      data-role="question"
      data-open={open || undefined}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-muted/40 px-3.5 py-3 data-open:border-primary/50"
    >
      <p
        id={labelId}
        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
      >
        <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />
        Question for you
      </p>
      <p dir="auto" className="text-pretty whitespace-pre-wrap wrap-anywhere text-foreground">
        {question}
      </p>
      {open ? (
        <p className="text-xs text-muted-foreground">Answer in the message box below.</p>
      ) : null}
    </section>
  );
}
