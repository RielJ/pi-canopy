/**
 * The rows of a user entry. Core sends messages to a session itself, and the harness saves those as
 * user messages too; `ViewOf` says which entries they are, so they do not show as the user's words.
 */
import type { Capabilities } from "@pi-canopy/shared/harness";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type {
  ChangedFilesRow,
  NoticeRow,
  PulledRow,
  ReviewBatchRow,
  TranscriptRow,
} from "@pi-canopy/shared/transcript/transcript-rows";
import type { TranscriptEntry } from "@/features/harness/port/transcript";

export type UserEntry = Extract<TranscriptEntry, { readonly kind: "user" }>;

/** What a message shows as. `user` without a text: the entry's own parts. */
export type UserBody =
  | { readonly kind: "user"; readonly text?: string }
  | ({ readonly kind: "pulled" } & Pick<PulledRow, "via" | "fromThreadId" | "title" | "summary">)
  | ({ readonly kind: "notice" } & Pick<NoticeRow, "notice" | "text" | "files">)
  | ({ readonly kind: "reviewBatch" } & Pick<ReviewBatchRow, "comments">);

export type UserEntryView = {
  /**
   * What core put before the message: `sent` as it is in the entry, `shown` its notes for the user,
   * `changedFiles` the files it says changed since the node read them.
   */
  readonly lead?: {
    readonly sent: string;
    readonly shown?: string;
    readonly changedFiles?: ChangedFilesRow["files"];
  };
  readonly body: UserBody;
  /** What went along after the body, each a row of its own. */
  readonly more?: readonly UserBody[];
};

/** Undefined: core knows nothing about the entry, so it is the user's. */
export type ViewOf = (entry: UserEntry, requestId?: string) => UserEntryView | undefined;

/** The timestamp of an entry the harness gave none for: plainly wrong beats made up. */
export const UNKNOWN_AT = 0;

/** The parts without the note that went before them. */
function withoutLead(parts: readonly UserPart[], lead: string | undefined): UserPart[] {
  const [first, ...rest] = parts;
  if (lead === undefined || first?.type !== "text") return [...parts];
  if (first.markdown === lead) return rest;
  return first.markdown.startsWith(`${lead}\n\n`)
    ? [{ ...first, markdown: first.markdown.slice(lead.length + 2) }, ...rest]
    : [...parts];
}

export function userRowsFrom(args: {
  readonly entry: UserEntry;
  readonly seq: number;
  readonly capabilities: Capabilities;
  readonly view?: UserEntryView | undefined;
}): TranscriptRow[] {
  const { entry, seq, capabilities, view } = args;
  const { key } = entry;
  const rows: TranscriptRow[] = [];
  // Entry seqs are whole numbers and an `earlier` row sits half a step below one.
  if (view?.lead?.shown !== undefined) {
    rows.push({
      kind: "notice",
      key: `${key}:lead`,
      seq: seq - 0.25,
      notice: "custom",
      text: view.lead.shown,
    });
  }
  if (view?.lead?.changedFiles !== undefined) {
    rows.push({
      kind: "changedFiles",
      key: `${key}:changed`,
      seq: seq - 0.2,
      at: entry.at ?? UNKNOWN_AT,
      files: view.lead.changedFiles,
    });
  }
  const bodies: readonly UserBody[] = [view?.body ?? { kind: "user" }, ...(view?.more ?? [])];
  bodies.forEach((body, index) => {
    const at = {
      key: index === 0 ? key : `${key}:joined:${index}`,
      // Below the `earlier` row of the next entry, however many there are.
      seq: seq + (0.4 * index) / bodies.length,
    };
    rows.push(bodyRow({ body, at, entry, capabilities, lead: view?.lead?.sent }));
  });
  return rows;
}

function bodyRow(args: {
  readonly body: UserBody;
  readonly at: { readonly key: string; readonly seq: number };
  readonly entry: UserEntry;
  readonly capabilities: Capabilities;
  readonly lead: string | undefined;
}): TranscriptRow {
  const { body, at, entry, capabilities, lead } = args;
  switch (body.kind) {
    case "user":
      return {
        kind: "user",
        ...at,
        at: entry.at ?? UNKNOWN_AT,
        parts:
          body.text === undefined
            ? withoutLead(entry.parts, lead)
            : [{ type: "text", markdown: body.text }],
        forkable: capabilities.fork.on,
      };
    case "pulled":
      return { ...body, ...at };
    case "notice":
      return { ...body, ...at, startsTurn: true };
    case "reviewBatch":
      return { ...body, ...at, at: entry.at ?? UNKNOWN_AT };
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
}
