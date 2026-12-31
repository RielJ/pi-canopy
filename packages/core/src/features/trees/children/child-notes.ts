/**
 * What canopy told a child, or its parent about it, while the child is open, and whether the user
 * stopped its last turn. The counts limit how often canopy repeats itself, so they are on record: a
 * restart does not start them over.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Store } from "@/features/store/store";
import type { NodeOutbox } from "../sessions/node-outbox";

export type NoteKind =
  /** To the child: its branch conflicts with its parent's. */
  | "conflict"
  /** To the parent: the child does not resolve its conflict. */
  | "conflict_told"
  /** To the child: the project's checks fail on its work. */
  | "check"
  /** To the parent: the child does not get the checks to pass. */
  | "check_told"
  /** To the parent: git failed while the child landed. */
  | "failure_told"
  /** To the child: it stopped without a report. */
  | "reminded"
  /** To the parent: the child stopped without a report again. */
  | "silence_told";

export interface ChildNotes {
  count(threadId: ThreadId, kind: NoteKind | "aborted"): number;
  /** Records whether the child's last turn was stopped. Sends nothing. */
  setAborted(threadId: ThreadId, aborted: boolean): void;
  /** Posts the text to `to` and counts it as a note about `threadId`, both or neither. */
  send(note: {
    readonly threadId: ThreadId;
    readonly kind: NoteKind;
    readonly to: ThreadId;
    readonly text: string;
  }): void;
  /**
   * New work of the child is on the branch above it. On record until `takeMerged`: core can stop, or
   * the child can get a message, before that landing counts, and the next one finds nothing new.
   */
  markMerged(threadId: ThreadId): void;
  /** Whether new work was merged since the last call. */
  takeMerged(threadId: ThreadId): boolean;
  /** Forgets the notes about the child: its work changed. What was merged stays merged. */
  clear(threadId: ThreadId): void;
}

export function createChildNotes({
  store,
  outbox,
  now = Date.now,
}: {
  store: Store;
  outbox: Pick<NodeOutbox, "post">;
  now?: () => number;
}): ChildNotes {
  const { db } = store;
  const insert = (threadId: ThreadId, kind: NoteKind | "aborted" | "merged"): number | bigint =>
    db
      .prepare("INSERT INTO child_notes (thread_id, kind, created_at) VALUES (?, ?, ?)")
      .run(threadId, kind, now()).lastInsertRowid;
  return {
    count: (threadId, kind) =>
      Number(
        db
          .prepare("SELECT COUNT(*) AS n FROM child_notes WHERE thread_id = ? AND kind = ?")
          .get(threadId, kind)?.["n"] ?? 0,
      ),
    send({ threadId, kind, to, text }) {
      store.transaction(() => {
        outbox.post({ key: `child-note:${insert(threadId, kind)}`, threadId: to, text });
      });
    },
    setAborted(threadId, aborted) {
      store.transaction(() => {
        db.prepare("DELETE FROM child_notes WHERE thread_id = ? AND kind = 'aborted'").run(
          threadId,
        );
        if (aborted) insert(threadId, "aborted");
      });
    },
    markMerged(threadId) {
      insert(threadId, "merged");
    },
    takeMerged: (threadId) =>
      db.prepare("DELETE FROM child_notes WHERE thread_id = ? AND kind = 'merged'").run(threadId)
        .changes > 0,
    clear(threadId) {
      db.prepare("DELETE FROM child_notes WHERE thread_id = ? AND kind <> 'merged'").run(threadId);
    },
  };
}
