/**
 * Tree workflow C5a: every open ask between nodes, read from the task graph
 * (`Harness.observeTaskGraph`) as the approval tracker reads parked approvals. An `ask` call that
 * sleeps on a `canopy.node_ask` key is an open ask; the key holds the whole ask, so nothing else is
 * stored and a restart keeps every ask open.
 *
 * Listeners get each asking thread whose open ask changed: the runtime (Waiting on B) and the build
 * queue (a parked run frees its slot) read it.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskGraph, TaskId } from "@earendil-works/pi-durable";
import type { Logger } from "pino";
import { NODE_ASK_SIGNAL, type OpenAskKey, parseNodeAskKey } from "./ask-signal";

/** An open ask, with the parked task and the key to signal. */
export type OpenAsk = OpenAskKey & { readonly task: TaskId; readonly key: string };

/** Pure: the open asks in `graph`, keyed by the asking thread. One per thread at most. */
export function openAsks(graph: TaskGraph): ReadonlyMap<string, OpenAsk> {
  const byAsker = new Map<string, OpenAsk>();
  for (const node of Object.values(graph.tasks)) {
    if (node.abortRequested || node.state.status !== "sleeping") continue;
    for (const signal of node.state.signals ?? []) {
      if (signal.signal !== NODE_ASK_SIGNAL) continue;
      const parsed = parseNodeAskKey(signal.key);
      if (parsed === undefined) continue;
      byAsker.set(parsed.from, { ...parsed, task: node.id, key: signal.key });
    }
  }
  return byAsker;
}

export type AskTracker = {
  /** Resolves once the observer is attached and the first graph is read. */
  ready(): Promise<void>;
  /** The thread's own open ask: it is parked on it. */
  open(threadId: string): OpenAsk | undefined;
  byAskId(askId: string): OpenAsk | undefined;
  all(): readonly OpenAsk[];
  /**
   * The open ask `askId` once the tracker sees it, or undefined after `ms`. A reply can come before
   * the asker's park reaches the task graph: the question is posted in the call, the park after it.
   */
  waitFor(askId: string, ms: number): Promise<OpenAsk | undefined>;
  /** Calls `listener` with each asking thread whose open ask changed; returns the unsubscribe. */
  subscribe(listener: (threadId: string) => void): () => void;
  stop(): void;
};

/** No open asks: for tests and servers without the threads feature. */
export const NO_ASKS: AskTracker = {
  ready: async () => undefined,
  open: () => undefined,
  byAskId: () => undefined,
  all: () => [],
  waitFor: async () => undefined,
  subscribe: () => () => undefined,
  stop: () => undefined,
};

export function createAskTracker({
  harness,
  log,
  context,
}: {
  harness: Pick<Harness, "observeTaskGraph">;
  log: Logger;
  context: Context;
}): AskTracker {
  let current: ReadonlyMap<string, OpenAsk> = new Map();
  let stopped = false;
  const listeners = new Set<(threadId: string) => void>();
  const apply = (graph: TaskGraph): void => {
    const next = openAsks(graph);
    const before = current;
    current = next;
    for (const thread of new Set([...before.keys(), ...next.keys()])) {
      if (before.get(thread)?.key === next.get(thread)?.key) continue;
      for (const listener of listeners) listener(thread);
    }
  };
  const observation = harness
    .observeTaskGraph(
      {
        advance: (call) => {
          if (call.kind !== "value") return;
          try {
            apply(call.value);
          } catch (err) {
            log.error({ err }, "ask tracker failed on a task graph change");
          }
        },
        end: () => undefined,
      },
      context,
    )
    .then((attached) => {
      if (stopped) attached.detach();
      else apply(attached.value);
      return attached;
    });
  observation.catch((err: unknown) => log.error({ err }, "ask tracker failed to start"));
  return {
    ready: async () => {
      await observation;
    },
    open: (threadId) => current.get(threadId),
    byAskId: (askId) => [...current.values()].find((ask) => ask.askId === askId),
    all: () => [...current.values()],
    waitFor: (askId, ms) => {
      const find = () => [...current.values()].find((ask) => ask.askId === askId);
      const now = find();
      if (now !== undefined || stopped) return Promise.resolve(now);
      return new Promise((resolve) => {
        const done = (found: OpenAsk | undefined) => {
          clearTimeout(timer);
          listeners.delete(listener);
          resolve(found);
        };
        const listener = () => {
          const found = find();
          if (found !== undefined) done(found);
        };
        const timer = setTimeout(() => done(undefined), ms);
        listeners.add(listener);
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: () => {
      stopped = true;
      listeners.clear();
      observation.then((attached) => attached.detach()).catch(() => undefined);
    },
  };
}
