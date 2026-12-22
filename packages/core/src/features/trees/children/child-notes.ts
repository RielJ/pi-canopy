/**
 * What canopy told a child, or its parent about it, while the child is open. The count limits how
 * often canopy repeats itself, so it is on record: a restart does not start it over.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Store } from "@/features/store/store";
import type { NodeOutbox } from "../sessions/node-outbox";

export type NoteKind =
  /** To the child: its branch conflicts with its parent's. */
  | "conflict"
  /** To the parent: the child does not resolve its conflict. */
  | "conflict_told"
  /** To the parent: git failed while the child landed. */
  | "failure_told";

export interface ChildNotes {
  count(threadId: ThreadId, kind: NoteKind): number;
  /** Posts the text to `to` and counts it as a note about `threadId`, both or neither. */
  send(note: {
    readonly threadId: ThreadId;
    readonly kind: NoteKind;
    readonly to: ThreadId;
    readonly text: string;
  }): void;
  /** Forgets the notes about the child: its work changed. */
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
  return {
    count: (threadId, kind) =>
      Number(
        db
          .prepare("SELECT COUNT(*) AS n FROM child_notes WHERE thread_id = ? AND kind = ?")
          .get(threadId, kind)?.["n"] ?? 0,
      ),
    send({ threadId, kind, to, text }) {
      store.transaction(() => {
        const { lastInsertRowid } = db
          .prepare("INSERT INTO child_notes (thread_id, kind, created_at) VALUES (?, ?, ?)")
          .run(threadId, kind, now());
        outbox.post({ key: `child-note:${lastInsertRowid}`, threadId: to, text });
      });
    },
    clear(threadId) {
      db.prepare("DELETE FROM child_notes WHERE thread_id = ?").run(threadId);
    },
  };
}
