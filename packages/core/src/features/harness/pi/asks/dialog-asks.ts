/**
 * A pi extension's dialog (`ctx.ui.select`, `confirm`, `input`, `editor`) as the port's ask, and
 * the ask's answer as the value the dialog resolves with.
 */
import type { DialogRequest } from "@pi-canopy/host/protocol/messages";
import type { HarnessEvent } from "../../port/events";
import { AskIdSchema, type SessionId, type TurnId } from "../../port/ids";

export type AskRequested = Extract<HarnessEvent, { readonly type: "askRequested" }>;

/** A dialog that waits in the host, with the event that announced it. */
export interface OpenAsk {
  readonly dialog: DialogRequest;
  readonly event: AskRequested;
}

const YES = "Yes";
const CONFIRM_OPTIONS = [YES, "No"] as const;

/** The dialog's own id is the ask's id, so a dialog taken back after a restart is the same ask. */
export function askOf({
  dialog,
  sessionId,
  turnId,
}: {
  readonly dialog: DialogRequest;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
}): AskRequested {
  return {
    type: "askRequested",
    sessionId,
    turnId,
    askId: AskIdSchema.parse(dialog.dialogId),
    question: questionOf(dialog),
    options: optionsOf(dialog),
  };
}

function questionOf({ title, message, placeholder, prefill }: DialogRequest): string {
  return [
    title,
    message,
    placeholder === undefined || placeholder === "" ? undefined : `(${placeholder})`,
    // The answer replaces this text, so the user must see it.
    prefill === undefined || prefill === "" ? undefined : `Current text:\n\n${prefill}`,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join("\n\n");
}

function optionsOf({ kind, options }: DialogRequest): readonly string[] {
  switch (kind) {
    case "select":
      return options ?? [];
    case "confirm":
      return CONFIRM_OPTIONS;
    case "input":
    case "editor":
    case "custom":
      return [];
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

const normalized = (text: string): string => text.trim().toLowerCase();

/** What the dialog resolves with; `null` is pi's own "cancelled". */
export function dialogAnswer(
  { kind, options = [] }: DialogRequest,
  answer: string | null,
): string | boolean | null {
  if (answer === null) return null;
  switch (kind) {
    case "select":
      // Options too long for a card are typed by hand, so case and spaces around do not count.
      return options.includes(answer)
        ? answer
        : (options.find((option) => normalized(option) === normalized(answer)) ?? null);
    case "confirm":
      return normalized(answer) === normalized(YES);
    case "input":
    case "editor":
      return answer;
    case "custom":
      return null;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
