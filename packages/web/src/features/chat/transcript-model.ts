/**
 * The transcript as rows a renderer draws (FR-30, FR-32): Durable entries joined with their tool
 * results, plus the outline and failure wording. Pure; no React.
 */
import type {
  EntryRecord,
  InboxItem,
  RunFailure,
  RunFailureReason,
  TranscriptItem,
} from "@earendil-works/pi-durable";

type ModelMessage = NonNullable<EntryRecord["model"]>[number];
export type UserMessage = Extract<ModelMessage, { role: "user" }>;
export type AssistantMessage = Extract<ModelMessage, { role: "assistant" }>;
export type ToolResultMessage = Extract<ModelMessage, { role: "toolResult" }>;
export type AssistantPart = AssistantMessage["content"][number];
export type ToolCallPart = Extract<AssistantPart, { type: "toolCall" }>;
export type ImagePart = {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
};

export type TranscriptRow =
  | { readonly kind: "user"; readonly key: string; readonly message: UserMessage }
  | {
      readonly kind: "assistant";
      readonly key: string;
      readonly message: AssistantMessage;
      /** The result of each tool call in `message.content`, by call id; missing while running. */
      readonly results: ReadonlyMap<string, ToolResultMessage>;
    }
  | { readonly kind: "notice"; readonly key: string; readonly text: string }
  | { readonly kind: "gap"; readonly key: string }
  | { readonly kind: "earlier"; readonly key: string }
  /** The run in flight: its partial answer, retries and running tools (read from `pi.live`). */
  | { readonly kind: "live"; readonly key: string }
  /** An input waiting in `pi.inbox` for the run to end (`followUp`) or for its next turn (`steer`). */
  | {
      readonly kind: "queued";
      readonly key: string;
      readonly mode: "followUp" | "steer";
      readonly text: string;
    }
  | { readonly kind: "failure"; readonly key: string; readonly text: string };

/** Entry kinds that only carry bookkeeping (no row). */
const NOTICE_KINDS: Readonly<Record<string, string>> = {
  "pi.compaction": "Earlier messages were summarized to fit the context window.",
  "pi.reset": "The context was reset here.",
};

function firstMessage(entry: EntryRecord): ModelMessage | undefined {
  return entry.model?.[0];
}

/**
 * Rows for `items`. A tool result joins the assistant message that called it; a result's row is
 * rebuilt when it arrives, and every other row keeps its message object.
 */
export function toRows(items: readonly TranscriptItem[]): TranscriptRow[] {
  const results = new Map<string, ToolResultMessage>();
  for (const item of items) {
    if (item.kind !== "entry") continue;
    const message = firstMessage(item.entry);
    if (message?.role === "toolResult") results.set(message.toolCallId, message);
  }

  const rows: TranscriptRow[] = [];
  for (const item of items) {
    if (item.kind === "earlier") {
      rows.push({ kind: "earlier", key: "earlier" });
      continue;
    }
    if (item.kind === "gap") {
      rows.push({ kind: "gap", key: `gap-${item.after}` });
      continue;
    }
    const { entry } = item;
    const key = String(entry.id);
    const notice = NOTICE_KINDS[entry.kind];
    if (notice !== undefined) {
      rows.push({ kind: "notice", key, text: notice });
      continue;
    }
    const message = firstMessage(entry);
    if (message?.role === "user") {
      rows.push({ kind: "user", key, message });
    } else if (message?.role === "assistant") {
      const own = new Map<string, ToolResultMessage>();
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const result = results.get(part.id);
        if (result !== undefined) own.set(part.id, result);
      }
      rows.push({ kind: "assistant", key, message, results: own });
    }
  }
  return rows;
}

/**
 * `next`, reusing each row of `previous` that draws the same thing, so a memoized row keeps its
 * props. Returns `previous` itself when nothing changed.
 */
export function reconcileRows(
  previous: readonly TranscriptRow[],
  next: readonly TranscriptRow[],
): readonly TranscriptRow[] {
  const byKey = new Map(previous.map((row) => [row.key, row]));
  let changed = previous.length !== next.length;
  const rows = next.map((row, index) => {
    const old = byKey.get(row.key);
    const kept = old !== undefined && sameRow(old, row) ? old : row;
    if (kept !== previous[index]) changed = true;
    return kept;
  });
  return changed ? rows : previous;
}

/** True when both rows draw the same thing: same messages, same tool results. */
export function sameRow(a: TranscriptRow, b: TranscriptRow): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  switch (a.kind) {
    case "user":
      return b.kind === "user" && a.message === b.message;
    case "assistant": {
      if (b.kind !== "assistant" || a.message !== b.message) return false;
      if (a.results.size !== b.results.size) return false;
      for (const [id, result] of a.results) if (b.results.get(id) !== result) return false;
      return true;
    }
    case "notice":
      return b.kind === "notice" && a.text === b.text;
    case "queued":
      return b.kind === "queued" && a.mode === b.mode && a.text === b.text;
    case "failure":
      return b.kind === "failure" && a.text === b.text;
    case "gap":
    case "earlier":
    case "live":
      return true;
    default: {
      const exhaustive: never = a;
      return exhaustive;
    }
  }
}

// ---- message content ----

type UserContent = UserMessage["content"];

/** The text of user content (a string, or its text parts joined). */
export function userText(content: UserContent): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

export function userImages(content: UserContent): ImagePart[] {
  if (typeof content === "string") return [];
  return content.flatMap((part) => (part.type === "image" ? [part] : []));
}

/** The text an assistant message shows (its text parts, in order). */
export function assistantText(message: Pick<AssistantMessage, "content">): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

export function toolResultText(result: ToolResultMessage): string {
  return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

export function toolResultImages(result: ToolResultMessage): ImagePart[] {
  return result.content.flatMap((part) => (part.type === "image" ? [part] : []));
}

/** Rows for inbox inputs waiting for a boundary (sent while a run was active), oldest first. */
export function queuedRows(items: readonly InboxItem[]): TranscriptRow[] {
  return items.flatMap((item): TranscriptRow[] => {
    if (item.mode === "write") return [];
    const content = item.content;
    const text =
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
    return [{ kind: "queued", key: `queued-${item.id}`, mode: item.mode, text }];
  });
}

// ---- usage footer (FR-32) ----

export type UsageSummary = {
  readonly model: string;
  readonly input: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
  readonly output: number;
};

export function usageOf(message: AssistantMessage): UsageSummary {
  const { usage } = message;
  return {
    model: message.responseModel ?? message.model,
    input: usage.input,
    cacheWrite: usage.cacheWrite,
    cacheRead: usage.cacheRead,
    output: usage.output,
  };
}

const COUNT = new Intl.NumberFormat("en-US");

export function formatCount(value: number): string {
  return COUNT.format(value);
}

// ---- failures ----

const FAILURE_TEXT: Record<RunFailureReason, string> = {
  model_error: "The model request failed.",
  no_model: "No model is set for this thread.",
  aborted: "Stopped.",
  reset: "The run was reset.",
  faulted: "The run hit an internal error.",
  orphaned: "The run was lost when the server restarted.",
  interrupted: "The run was interrupted.",
  restart_limit: "The run kept crashing, so it was stopped.",
  nothing_to_answer: "There was nothing to answer.",
  turn_limit: "The run reached its turn limit.",
};

/** A failed run's reason as a sentence, with Durable's detail when it has one. */
export function describeFailure(failure: Pick<RunFailure, "reason" | "detail">): string {
  const text = FAILURE_TEXT[failure.reason];
  return failure.detail === undefined || failure.detail === "" ? text : `${text} ${failure.detail}`;
}

// ---- outline (FR-31) ----

export type Heading = { readonly level: number; readonly text: string; readonly slug: string };

const FENCE = /^\s{0,3}(```|~~~)/;
const ATX = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

/** The ATX headings of `markdown`, skipping fenced code. Slugs are unique per message. */
export function headingsOf(markdown: string): Heading[] {
  const headings: Heading[] = [];
  const seen = new Map<string, number>();
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1];
      if (fence === undefined) fence = marker;
      else if (marker === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const match = ATX.exec(line);
    if (match === null) continue;
    const level = match[1]?.length ?? 1;
    const text = (match[2] ?? "").replaceAll(/[*_`]/g, "");
    const base = slugify(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    headings.push({ level, text, slug: count === 0 ? base : `${base}-${count}` });
  }
  return headings;
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
      .replaceAll(/^-|-$/g, "") || "section"
  );
}

/** A one-line label for a message in the outline. */
export function outlineLabel(text: string): string {
  const line = text.split("\n").find((each) => each.trim() !== "") ?? "";
  const plain = line.replace(/^#+\s*/, "").trim();
  return plain.length > 80 ? `${plain.slice(0, 79)}…` : plain;
}
