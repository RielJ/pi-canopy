/**
 * Decision mode (option1-rewrite.md, "Decision mode", slice 42c): what a thread's agent waits on,
 * as one list the stepper walks. Three sources block the agent: the node's ask to another node,
 * its tool calls waiting for approval, and a pi node's extension dialogs (the `canopy.cards` doc).
 * Pure functions; the stepper and the markers draw what these return.
 */
import type { Card } from "@pi-canopy/shared/engine/cards";
import type { OpenAskView } from "@pi-canopy/shared/journal/messaging";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";

export type DecisionItem =
  | { kind: "ask"; key: string; ask: OpenAskView }
  | { kind: "approval"; key: string; approval: PendingApproval }
  | { kind: "card"; key: string; card: Card };

/** Oldest source first: the ask, then approvals by task, then dialogs by card id. */
export function decisionItems({
  ask,
  approvals,
  cards,
}: {
  ask: OpenAskView | undefined;
  approvals: readonly PendingApproval[] | undefined;
  cards: readonly Card[];
}): DecisionItem[] {
  return [
    ...(ask === undefined ? [] : [{ kind: "ask" as const, key: `ask:${ask.askId}`, ask }]),
    ...(approvals ?? []).map((approval) => ({
      kind: "approval" as const,
      key: `approval:${approval.taskId}`,
      approval,
    })),
    ...cards.map((card) => ({ kind: "card" as const, key: `card:${card.id}`, card })),
  ];
}

/** The items the stepper still shows: the ones the user has not set aside. */
export function pendingItems(
  items: readonly DecisionItem[],
  skipped: ReadonlySet<string>,
): DecisionItem[] {
  return items.filter((item) => !skipped.has(item.key));
}

/** How the user resolved an item. */
export type Outcome = "approved" | "denied" | "answered" | "rejected";

/** The one-line receipt a resolved item leaves at its source: "Approved bash `rm -rf dist` · 14:03". */
export type Receipt = { key: string; text: string; quote?: string; at: string };

const OUTCOME_WORD: Record<Outcome, string> = {
  approved: "Approved",
  denied: "Denied",
  answered: "Answered",
  rejected: "Rejected",
};

/** The receipt for `item`, stamped with `at` (already formatted, such as "14:03"). */
export function receiptOf(item: DecisionItem, outcome: Outcome, at: string): Receipt {
  const word = OUTCOME_WORD[outcome];
  switch (item.kind) {
    case "ask":
      return { key: item.key, text: `${word} for ${item.ask.toTitle}`, at };
    case "approval": {
      const { quote } = toolMarker(item.approval);
      return { key: item.key, text: `${word} ${item.approval.tool}`, quote, at };
    }
    case "card": {
      const prompt = item.card.prompt;
      if (prompt.kind === "approval") {
        const { quote } = toolMarker(prompt.request);
        return { key: item.key, text: `${word} ${prompt.request.tool}`, quote, at };
      }
      const title = prompt.kind === "ask_user" ? "a question" : clip(prompt.title);
      return { key: item.key, text: `${word} ${title}`, at };
    }
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}

/** The longest command or path a marker quotes before it cuts with an ellipsis. */
const QUOTE_MAX = 48;

function clip(text: string): string {
  const line = text.split("\n", 1)[0] ?? "";
  return line.length > QUOTE_MAX ? `${line.slice(0, QUOTE_MAX - 1)}…` : line;
}

/**
 * What a marker says the agent wants, with the quoted part separate so it draws as code:
 * "Wants to run `rm -rf dist`", "Wants to edit `thread.ts`", "Asked a question".
 */
export function markerParts(item: DecisionItem): { text: string; quote?: string } {
  switch (item.kind) {
    case "ask":
      return { text: `Asked ${item.ask.toTitle} a question` };
    case "approval":
      return toolMarker(item.approval);
    case "card":
      return cardMarker(item.card);
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}

/**
 * A tool call's marker. `detail` is the command for `bash` and `run` and the path for `write` and
 * `edit` (`build-tools.ts`), so a write quotes the file name only.
 */
function toolMarker({ tool, argv, detail }: Pick<PendingApproval, "tool" | "argv" | "detail">): {
  text: string;
  quote?: string;
} {
  if (tool === "write" || tool === "edit") {
    return { text: `Wants to ${tool}`, quote: clip(basename(detail)) };
  }
  const verb = tool === "bash" || tool === "run" ? "run" : `use ${tool}`;
  const subject = argv === undefined ? detail : argv.join(" ");
  return subject.trim() === ""
    ? { text: `Wants to ${verb}` }
    : { text: `Wants to ${verb}`, quote: clip(subject) };
}

function cardMarker(card: Card): { text: string; quote?: string } {
  const prompt = card.prompt;
  switch (prompt.kind) {
    case "approval":
      return toolMarker(prompt.request);
    case "ask_user":
      return { text: "Asked a question" };
    case "select":
    case "confirm":
    case "input":
    case "editor":
      return { text: `Asked: ${clip(prompt.title)}` };
    default: {
      const exhaustive: never = prompt;
      return exhaustive;
    }
  }
}

function basename(path: string): string {
  const trimmed = (path.split("\n", 1)[0] ?? "").trim();
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed;
}
