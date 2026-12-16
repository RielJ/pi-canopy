/**
 * A pi node's transcript on the sync `thread` topic (option1-rewrite.md, "Live UI path"): the same
 * `thread.value` then `thread.ops` a Durable thread sends, so the chat page renders both.
 *
 * A node's view is built when the first watcher arrives: the session file's entries, then, when
 * the node's session is open, the host's replay for the run state the file lacks. Live events fold
 * in from then on. Entries are keyed by ordinal, so one seen in the file and in an event counts
 * once; run-state events are skipped by `seq` once seen. The view is dropped with its last watcher.
 *
 * The node's open dialog cards (an extension's select, confirm, input or editor) ride along as the
 * `canopy.cards` doc, as on a Terminal tab. Approval cards do not: the graph node carries them.
 */
import { diffRevisions } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import type { SessionEvent } from "@pi-canopy/host/protocol/messages";
import type { Card } from "@pi-canopy/shared/engine/cards";
import { TERMINAL_CARDS_DOC } from "@pi-canopy/shared/terminal/terminal-api";
import {
  readSessionFile as readFile,
  type SessionFileContents,
} from "@pi-canopy/host/protocol/read-session";
import { LiveDoc, type PiThreadView } from "@/features/engine/live/live-doc";
import type { NodeRuntime } from "../nodes/node-runtime";
import type { TreeRows } from "../tree-rows";

export type PiNodeRelaySink = {
  value(value: JsonValue): void;
  ops(ops: ReturnType<typeof diffRevisions>): void;
};

export type PiNodeRelay = { stop(): void };

class NodeView {
  readonly doc: LiveDoc;
  readonly listeners = new Set<() => void>();
  /** Live events that arrived while the view was built; applied after the replay. */
  pending: SessionEvent[] | undefined = [];
  ready: Promise<void> = Promise.resolve();
  private lastSeq = 0;
  private notifyQueued = false;

  constructor(conversationId: number) {
    this.doc = new LiveDoc(conversationId);
  }

  onEvent(event: SessionEvent): void {
    if (this.pending !== undefined) {
      this.pending.push(event);
      return;
    }
    this.apply(event);
  }

  apply({ seq, event }: SessionEvent): void {
    if (seq <= this.lastSeq) return;
    this.lastSeq = seq;
    this.doc.applyEvent(event);
    this.changed();
  }

  restart(): void {
    this.lastSeq = 0;
  }

  changed(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    setImmediate(() => {
      this.notifyQueued = false;
      for (const listener of this.listeners) listener();
    });
  }
}

export class PiNodeViews {
  private readonly views = new Map<string, NodeView>();

  constructor(
    private readonly options: {
      rows: Pick<TreeRows, "node">;
      nodes: Pick<NodeRuntime, "openNow">;
      readSessionFile?: (file: string) => Promise<SessionFileContents>;
      /** The node's open cards. */
      cards?: (nodeId: string) => readonly Card[];
    },
  ) {}

  /** Call after one of the node's cards opened or closed. */
  cardsChanged(nodeId: string): void {
    this.views.get(nodeId)?.changed();
  }

  /** Pass `NodeRuntime`'s `onEvent` here. */
  onEvent(nodeId: string, event: SessionEvent): void {
    this.views.get(nodeId)?.onEvent(event);
  }

  /** Pass `NodeRuntime`'s `onOpen` here. */
  onOpen(nodeId: string): void {
    this.views.get(nodeId)?.restart();
  }

  /** The node's current view; undefined while no one watches it. */
  view(nodeId: string): PiThreadView | undefined {
    const view = this.views.get(nodeId);
    return view === undefined ? undefined : this.withCards(nodeId, view.doc.view());
  }

  /**
   * Builds the node's view if needed and calls `onChange` after each change, at most once per
   * event-loop turn. Undefined for a node that does not exist.
   */
  async watch(
    nodeId: string,
    onChange: () => void,
  ): Promise<{ view(): PiThreadView; stop(): void } | undefined> {
    const row = this.options.rows.node(nodeId);
    if (row === undefined) return undefined;
    let view = this.views.get(nodeId);
    if (view === undefined) {
      const built = new NodeView(row.nodeNo);
      view = built;
      this.views.set(nodeId, built);
      built.ready = this.build(nodeId, row.sessionFile, built).catch((error: unknown) => {
        if (this.views.get(nodeId) === built) this.views.delete(nodeId);
        throw error;
      });
    }
    const current = view;
    current.listeners.add(onChange);
    try {
      await current.ready;
    } catch (error) {
      current.listeners.delete(onChange);
      throw error;
    }
    return {
      view: () => this.withCards(nodeId, current.doc.view()),
      stop: () => {
        current.listeners.delete(onChange);
        if (current.listeners.size === 0 && this.views.get(nodeId) === current) {
          this.views.delete(nodeId);
        }
      },
    };
  }

  private withCards(nodeId: string, view: PiThreadView): PiThreadView {
    const cards = (this.options.cards?.(nodeId) ?? []).filter(
      (card) => card.prompt.kind !== "approval",
    );
    if (cards.length === 0) return view;
    return { ...view, docs: { ...view.docs, [TERMINAL_CARDS_DOC]: { cards: [...cards] } } };
  }

  private async build(nodeId: string, file: string | undefined, view: NodeView): Promise<void> {
    const read = this.options.readSessionFile ?? readFile;
    // A node whose session never opened has no file yet.
    if (file !== undefined) view.doc.addFile(await read(file).catch(() => ({ entries: [] })));
    const open = this.options.nodes.openNow(nodeId);
    const replayed =
      open === undefined
        ? []
        : (
            await open.connection.request("session.replay", {
              sessionKey: open.sessionKey,
              sinceSeq: 0,
            })
          ).events;
    const live = view.pending ?? [];
    view.pending = undefined;
    for (const event of [...replayed, ...live].sort((a, b) => a.seq - b.seq)) view.apply(event);
  }
}

function toJson(view: PiThreadView): JsonValue {
  // The view holds pi's message objects (interfaces); a round trip gives the delta its JSON type.
  return JSON.parse(JSON.stringify(view));
}

/** Sends the node's view, then ops after each change. Undefined for an unknown node. */
export async function openPiNodeRelay({
  views,
  nodeId,
  sink,
}: {
  views: Pick<PiNodeViews, "watch">;
  nodeId: string;
  sink: PiNodeRelaySink;
}): Promise<PiNodeRelay | undefined> {
  let sent: JsonValue | undefined;
  let handle: Awaited<ReturnType<PiNodeViews["watch"]>>;
  handle = await views.watch(nodeId, () => {
    if (sent === undefined || handle === undefined) return;
    const next = toJson(handle.view());
    const ops = diffRevisions(sent, next);
    if (ops.length === 0) return;
    sent = next;
    sink.ops(ops);
  });
  const watch = handle;
  if (watch === undefined) return undefined;
  sent = toJson(watch.view());
  sink.value(sent);
  return { stop: () => watch.stop() };
}
