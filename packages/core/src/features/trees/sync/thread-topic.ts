/**
 * The `thread` sync topic (§5): a `thread.snapshot`, then the thread's live rows, stream and tool
 * output from `LiveStream`, and `thread.header`, `thread.composer`, `thread.cards` and `thread.forks`
 * whenever they change. `thread.needsYou` follows the snapshot and every change to it in the thread's subtree.
 *
 * F51: the topic listens to the session before it reads the transcript and holds every event until
 * the snapshot is out, so no event falls between the read and the stream. The stream starts at
 * `nextSeq = entries.length` from that same read, and an entry the read already has keeps its
 * position (`LiveStream`'s `saved`).
 *
 * A node that starts editing continues in another session. The topic then sends a new snapshot and
 * follows that session.
 *
 * Not built here: plans (empty), queued rows, and resuming from `fromKey` (every
 * subscribe gets a fresh snapshot).
 */
import { memberOfThread } from "@pi-canopy/shared/background-runs/background-runs";
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { ListRowsQuerySchema } from "@pi-canopy/shared/threads/thread-routes";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import type { Logger } from "pino";
import type { HarnessEvent } from "@/features/harness/port/events";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { SessionId } from "@/features/harness/port/ids";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { TopicRegistry, Unsubscribe } from "@/features/sync/topics";
import { LiveStream, type Schedule } from "@/features/transcript/live-stream";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import type { ViewOf } from "@/features/transcript/user-rows";
import type { ForkGroups } from "../forks/fork-groups";
import type { SentMessages } from "../messages/sent-messages";
import type { ReadModel } from "../read-model/read-model";
import { rowsPage, withEarlier } from "../read-model/rows";
import type { RecordChange, ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { BackgroundSources } from "../sessions/background-sources";
import { createActivityWatch } from "./activity-watch";
import { subscribeMember } from "./member-topic";
import { coalesced, createSerial, gate } from "./serial";
import {
  isActivityEvent,
  sessionOf,
  type ThreadSession,
  watchSession,
  type WatchedSession,
} from "./session-watch";

export type ThreadTopicDeps = {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly readModel: ReadModel;
  readonly forkGroups: ForkGroups;
  readonly sent: Pick<SentMessages, "claim" | "viewOf">;
  /** Where a `bgrun:` id, a background run's member, is read from. */
  readonly sources: BackgroundSources;
  readonly log: Logger;
  /** Wall clock for `durationMs` (F50). */
  readonly clock: () => number;
  /** The stream's coalescing timer; tests pass a manual one. */
  readonly schedule?: Schedule;
};

/** The snapshot holds the newest page, the size the rows route answers by default. */
const SNAPSHOT_QUERY = ListRowsQuerySchema.parse({});

export function registerThreadTopic(args: ThreadTopicDeps & { readonly topics: TopicRegistry }) {
  const { topics, ...deps } = args;
  topics.register("thread", {
    subscribe: (params, send) => {
      const member = memberOfThread(params.id);
      return member === undefined
        ? subscribeThread({ deps, id: params.id, send })
        : subscribeMember({ deps, member, send });
    },
  });
}

type Read<S extends ThreadSession> = {
  readonly session: S;
  readonly entries: readonly TranscriptEntry[];
};
type Connected = Read<WatchedSession>;

async function subscribeThread(args: {
  readonly deps: ThreadTopicDeps;
  readonly id: ThreadId;
  readonly send: (message: ServerMessage) => void;
}): Promise<Unsubscribe> {
  const { deps, id, send } = args;
  const { records, registry, readModel, forkGroups, log } = deps;
  const first = records.getThread(id);
  if (first === undefined) throw new Error(`No thread ${id}`);

  const viewOf: ViewOf = (entry, requestId) => {
    // The node's own listener claims it too, but can hear the event after this one.
    if (requestId !== undefined) deps.sent.claim({ threadId: id, requestId, entry });
    return deps.sent.viewOf(id, entry);
  };

  let closed = false;
  let session: WatchedSession | null = null;
  let stream: LiveStream | null = null;
  /** The session whose rows the subscriber has. Another session's must replace them. */
  let shown: SessionId | null = null;
  /** The rows it got of a session that nothing attached yet, by key and as JSON. */
  let savedRows = new Map<string, string>();
  let buffered: HarnessEvent[] = [];
  const sent = { header: "", composer: "", needsYou: "", forks: "" };
  /** The open cards this subscriber has: key and JSON. */
  let sentCards = new Map<string, string>();
  const snapshotSent = gate();
  const serial = createSerial({
    ready: snapshotSent.ready,
    isClosed: () => closed,
    onError: (error) => log.error({ err: error, threadId: id }, "thread topic update failed"),
  });

  const remembered = (cards: readonly DecisionCard[]) =>
    new Map(cards.map((card) => [card.key, JSON.stringify(card)]));

  const pushCards = (): void => {
    const cards = readModel.cards(id);
    const now = remembered(cards);
    const upsert = cards.filter((card) => sentCards.get(card.key) !== now.get(card.key));
    const remove = [...sentCards.keys()].filter((key) => !now.has(key));
    sentCards = now;
    if (upsert.length + remove.length > 0) send({ type: "thread.cards", id, upsert, remove });
  };

  const pushNeedsYou = (): void => {
    const view = readModel.needsYou(id);
    if (view === undefined) return;
    const json = JSON.stringify(view);
    if (json === sent.needsYou) return;
    sent.needsYou = json;
    send({ type: "thread.needsYou", id, view });
  };

  // A fork's session changes its status and its Complete button.
  const forkActivity = createActivityWatch({
    records,
    registry,
    includes: ({ parentId }) => parentId === id,
    onActivity: () => refreshForks(),
  });
  const refreshForks = coalesced(serial, async () => {
    forkActivity.watchTree(first.treeId);
    const groups = await forkGroups.of(id);
    const json = JSON.stringify(groups);
    if (closed || json === sent.forks) return;
    sent.forks = json;
    send({ type: "thread.forks", id, groups });
  });

  /** The header of a driver or a head shows how the trees it started are doing. */
  const canStart = first.role === "driver" || first.parentId === null;
  const driverActivity = createActivityWatch({
    records,
    registry,
    onActivity: () => refreshDriver(),
  });
  const watchLaunched = (): void => {
    if (!canStart) return;
    for (const tree of records.listTrees({ driverId: id })) driverActivity.watchTree(tree.id);
  };
  const refreshDriver = coalesced(serial, async () => {
    watchLaunched();
    await pushState();
  });
  /** Also for a tree or thread that is gone: it can have been in a launched tree. */
  const isLaunched = (change: RecordChange): boolean => {
    if (!canStart) return false;
    const treeId = change.kind === "tree" ? change.id : records.getThread(change.id)?.treeId;
    const tree = treeId === undefined ? undefined : records.getTree(treeId);
    return tree === undefined || tree.driverId === id;
  };

  /** Sends the header, composer and cards when they differ from what this subscriber has. */
  const pushState = async (): Promise<void> => {
    const [header, composer] = await Promise.all([readModel.header(id), readModel.composer(id)]);
    if (closed) return;
    if (header !== undefined) {
      const json = JSON.stringify(header);
      if (json !== sent.header) {
        sent.header = json;
        send({ type: "thread.header", id, header });
      }
    }
    if (composer !== undefined) {
      const json = JSON.stringify(composer);
      if (json !== sent.composer) {
        sent.composer = json;
        send({ type: "thread.composer", id, composer });
      }
    }
    pushCards();
  };

  const onEvent = (event: HarnessEvent): void => {
    if (closed) return;
    if (stream === null) {
      buffered.push(event);
      return;
    }
    stream.handle(event);
    if (isActivityEvent(event)) serial(pushState);
  };

  /**
   * Listens to the thread's session, then reads its transcript (F51). Null when it has none, or
   * the topic follows it already.
   */
  const connect = async (thread: ThreadRecord): Promise<Connected | null> => {
    if (session !== null) {
      if (session.sessionId === thread.sessionId) return null;
      session.unsubscribe();
      stream?.dispose();
      session = null;
      stream = null;
      buffered = [];
    }
    const watched = watchSession({ records, registry, thread, listener: onEvent });
    if (watched === null) return null;
    session = watched;
    return read(watched);
  };

  const read = async <S extends ThreadSession>(from: S): Promise<Read<S>> => {
    const entries = await from.harness.transcript({ sessionId: from.sessionId });
    return { session: from, entries: entries.ok ? entries.value : [] };
  };

  /**
   * A session that nothing attached since the server started has no events, but its chat is saved.
   * Viewing it attaches nothing: that can make a worktree again. `connect` follows it once a
   * message attaches it.
   */
  const readSaved = async (thread: ThreadRecord): Promise<Read<ThreadSession> | null> => {
    const from = sessionOf({ records, registry, thread });
    return from === null ? null : read(from);
  };

  const allRows = ({ session: { capabilities }, entries }: Read<ThreadSession>): TranscriptRow[] =>
    rowsFromEntries({ entries, capabilities, viewOf });

  /** Starts the stream after the read and plays the events held since the subscribe. */
  const startStream = ({ session: watched, entries }: Connected): void => {
    stream = new LiveStream({
      threadId: id,
      capabilities: watched.capabilities,
      nextSeq: entries.length,
      saved: entries,
      emit: send,
      viewOf,
      clock: deps.clock,
      ...(deps.schedule === undefined ? {} : { schedule: deps.schedule }),
    });
    shown = watched.sessionId;
    savedRows = new Map();
    const held = buffered;
    buffered = [];
    for (const event of held) stream.handle(event);
    if (held.some(isActivityEvent)) serial(pushState);
  };

  const sendSnapshot = async (connected: Read<ThreadSession> | null): Promise<void> => {
    const page = connected === null ? null : snapshotPage(connected, viewOf);
    const [header, composer, forks] = await Promise.all([
      readModel.header(id),
      readModel.composer(id),
      forkGroups.of(id),
    ]);
    if (header === undefined || composer === undefined) throw new Error(`No thread ${id}`);
    if (closed) return;
    sent.forks = JSON.stringify(forks);
    sent.header = JSON.stringify(header);
    sent.composer = JSON.stringify(composer);
    const cards = readModel.cards(id);
    sentCards = remembered(cards);
    send({
      type: "thread.snapshot",
      id,
      header,
      composer,
      rows: page === null ? [] : withEarlier(page),
      more: page?.more ?? false,
      cards,
      forks,
      plans: [],
    });
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    stopChanges();
    forkActivity.close();
    driverActivity.close();
    session?.unsubscribe();
    stream?.dispose();
  };

  const stopChanges = records.onChange((change) => {
    if (isLaunched(change)) refreshDriver();
    if (change.kind === "tree" && change.id !== first.treeId) return;
    if (change.kind === "thread" && change.id !== id) {
      // It can be below this one, or have moved there.
      if (records.getThread(change.id)?.treeId === first.treeId) {
        serial(async () => pushNeedsYou());
      }
      // Also for a thread that is gone: it can have been a fork of this one.
      refreshForks();
      return;
    }
    serial(async () => {
      const thread = records.getThread(id);
      if (thread === undefined) return;
      // A session that started after the subscribe, or replaced the one before: its rows, then its stream.
      const connected = await connect(thread);
      if (connected !== null && !closed) {
        if (shown === null || shown === connected.session.sessionId) {
          const rows = allRows(connected).filter(
            (row) => savedRows.get(row.key) !== JSON.stringify(row),
          );
          if (rows.length > 0) send({ type: "thread.rows", id, upsert: rows, remove: [] });
        } else {
          await sendSnapshot(connected);
        }
        if (!closed) startStream(connected);
      }
      await pushState();
      if (!closed) pushNeedsYou();
    });
    refreshForks();
  });

  try {
    const connected = await connect(first);
    forkActivity.watchTree(first.treeId);
    watchLaunched();
    const saved = connected === null ? await readSaved(first) : null;
    await sendSnapshot(connected ?? saved);
    if (saved !== null) {
      shown = saved.session.sessionId;
      savedRows = new Map(allRows(saved).map((row) => [row.key, JSON.stringify(row)]));
    }
    pushNeedsYou();
    if (connected !== null) startStream(connected);
    snapshotSent.open();
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

function snapshotPage(
  connected: Read<ThreadSession>,
  viewOf: ViewOf,
): { rows: TranscriptRow[]; more: boolean } {
  const page = rowsPage({
    entries: connected.entries,
    capabilities: connected.session.capabilities,
    query: SNAPSHOT_QUERY,
    viewOf,
  });
  // Without `before` there is no unknown key, so the page always exists.
  return page.kind === "page" ? page : { rows: [], more: false };
}
