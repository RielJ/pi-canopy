/**
 * What a client rebuilds from the thread topic: the last `thread.value` advanced by each
 * `thread.ops` (Chord `applyImmutable`), and every entry any value held, by id. A reconnect with
 * `from` feeds the same mirror, as the web client's `ConversationTranscript` would.
 */
import { assertValidOp, applyImmutable, type Op } from "@earendil-works/chord/delta";
import type { ServerMessage } from "@pi-canopy/shared/sync/messages";
import { z } from "zod";

const ViewSchema = z.object({
  entries: z.array(z.looseObject({ id: z.number() })),
  before: z.number().optional(),
  docs: z.record(z.string(), z.unknown()),
});
export type MirroredView = z.infer<typeof ViewSchema>;

/** A `thread.value` payload as the client reads it. */
export function parseView(value: unknown): MirroredView {
  return ViewSchema.parse(value);
}

function opsOf(value: unknown): Op[] {
  if (!Array.isArray(value)) throw new Error("thread.ops carries no op array");
  return value.map((op: unknown) => {
    assertValidOp(op);
    return op;
  });
}

export type ThreadMirror = {
  /** Take every frame the client has not fed yet. Returns the views taken, with their arrival. */
  feed(frames: readonly { at: number; message: ServerMessage }[]): void;
  /** Forget the frames fed so far (a new client), keeping the rebuilt state. */
  reconnected(): void;
  readonly view: MirroredView | undefined;
  /** Every entry seen, ascending by id. */
  entries(): readonly { id: number }[];
  /** The newest entry id seen, or undefined. */
  newest(): number | undefined;
  /** When an entry matching `match` first appeared (the arrival time of its frame). */
  firstSeen(match: (entry: { id: number }) => boolean): number | undefined;
  /** `thread.ops` frames taken. */
  readonly opsFrames: number;
};

export function createThreadMirror(threadId: string): ThreadMirror {
  let raw: unknown;
  let view: MirroredView | undefined;
  let fed = 0;
  let opsFrames = 0;
  const entries = new Map<number, { id: number }>();
  const seenAt = new Map<number, number>();

  function take(at: number): void {
    view = parseView(raw);
    for (const entry of view.entries) {
      if (!entries.has(entry.id)) seenAt.set(entry.id, at);
      entries.set(entry.id, entry);
    }
  }

  return {
    feed(frames) {
      for (const { at, message } of frames.slice(fed)) {
        if (message.type === "thread.value" && message.id === threadId) {
          // JSON round trip: the wire value, which drops `undefined` fields.
          raw = message.value;
          take(at);
        } else if (message.type === "thread.ops" && message.id === threadId) {
          raw = applyImmutable(raw, opsOf(message.ops));
          opsFrames += 1;
          take(at);
        }
      }
      fed = frames.length;
    },
    reconnected() {
      fed = 0;
    },
    get view() {
      return view;
    },
    get opsFrames() {
      return opsFrames;
    },
    entries: () => [...entries.values()].toSorted((a, b) => a.id - b.id),
    newest: () => (entries.size === 0 ? view?.before : Math.max(...entries.keys())),
    firstSeen(match) {
      for (const [id, entry] of entries) if (match(entry)) return seenAt.get(id);
      return undefined;
    },
  };
}
