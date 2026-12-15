/**
 * Reads a pi session file without opening it in pi: the server shows idle sessions this way, and
 * only a host ever writes a session file (option1-rewrite.md, "One owner per session file").
 *
 * A host may be appending while this reads, so a torn last line is skipped like any malformed
 * line, as pi's own loader does. Ordinals follow `session-entries.ts`.
 */
import { readFile } from "node:fs/promises";
import {
  type OrdinalEntry,
  SESSION_FILE_VERSION,
  SessionFileHeader,
  WireSessionEntry,
} from "./session-entries";

export interface SessionFileContents {
  /** Absent when the file does not exist yet: pi writes it after the first reply. */
  header?: SessionFileHeader;
  entries: OrdinalEntry[];
}

export class UnsupportedSessionVersion extends Error {
  constructor(
    readonly path: string,
    readonly version: number | undefined,
  ) {
    super(
      `${path}: session file version ${version ?? 1}; canopy reads version ${SESSION_FILE_VERSION}`,
    );
  }
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function readSessionFile(path: string): Promise<SessionFileContents> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return { entries: [] };
    throw error;
  }
  let header: SessionFileHeader | undefined;
  const entries: OrdinalEntry[] = [];
  let ordinal = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const value = parseLine(line);
    if (value === undefined) continue;
    const asHeader = SessionFileHeader.safeParse(value);
    if (asHeader.success) {
      if ((asHeader.data.version ?? 1) !== SESSION_FILE_VERSION) {
        throw new UnsupportedSessionVersion(path, asHeader.data.version);
      }
      header = asHeader.data;
      continue;
    }
    ordinal += 1;
    const entry = WireSessionEntry.safeParse(value);
    if (entry.success) entries.push({ ordinal, entry: entry.data });
  }
  return header === undefined ? { entries } : { header, entries };
}
