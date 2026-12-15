/**
 * pi session entries as they cross the host ↔ server boundary (option1-rewrite.md, "Live UI
 * path"). A live session sends each entry it appends as a `canopy_entries` event; the server reads
 * an idle session's file with `read-session.ts`. Both number entries the same way, so one fold
 * builds the view from either.
 *
 * An entry's ordinal is its 1-based position among the file's entries (the header line excluded,
 * malformed lines skipped), the order `SessionManager.getEntries()` returns them in.
 */
import { z } from "zod";

/** The session file format version these schemas describe (pi's `CURRENT_SESSION_VERSION`). */
export const SESSION_FILE_VERSION = 3;

/** The fields every pi `SessionEntry` has; the rest pass through for the fold to read. */
export const WireSessionEntry = z.looseObject({
  type: z.string().min(1),
  id: z.string().min(1),
  parentId: z.string().nullable(),
  timestamp: z.string(),
});
export type WireSessionEntry = z.infer<typeof WireSessionEntry>;

export const SessionFileHeader = z.looseObject({
  type: z.literal("session"),
  version: z.number().optional(),
  id: z.string().min(1),
  cwd: z.string(),
  timestamp: z.string(),
});
export type SessionFileHeader = z.infer<typeof SessionFileHeader>;

export interface OrdinalEntry {
  ordinal: number;
  entry: WireSessionEntry;
}

export const CANOPY_ENTRIES_EVENT = "canopy_entries";

/**
 * Entries the session appended since the last such event. pi persists a message after it emits
 * `message_end`, so the host sends these right after the event that caused them.
 */
export const CanopyEntriesEvent = z.object({
  type: z.literal(CANOPY_ENTRIES_EVENT),
  /** The ordinal of `entries[0]`; the rest follow in order. */
  first: z.int().positive(),
  entries: z.array(WireSessionEntry),
});
export type CanopyEntriesEvent = z.infer<typeof CanopyEntriesEvent>;
