/**
 * A Terminal tab on the sync `thread` topic, under the id `terminal:<tabId>`: the same messages a
 * tree thread sends, so the chat page reads both alike. The snapshot holds every row: the route for
 * older rows knows only tree threads.
 *
 * A subscriber that joins during a turn gets the turn's events again after the snapshot, so it sees
 * the reply from its start. A reopened session or a compaction sends a new snapshot.
 */
import type { AnswerableCard } from "@pi-canopy/shared/cards/cards";
import type { Capabilities } from "@pi-canopy/shared/harness";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import {
  type TerminalTab,
  type TerminalTabId,
  terminalThreadId,
} from "@pi-canopy/shared/terminal/terminal-tab";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type { SyncTopic } from "@pi-canopy/shared/sync/sync";
import type { TopicRegistry, Unsubscribe } from "@/features/sync/topics";
import { LiveStream, type Schedule } from "@/features/transcript/live-stream";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import type { TimedEvent } from "./tab-session";
import type { TerminalTabs } from "./terminal-tabs";

const PREFIX = terminalThreadId("");
const TREE_ONLY = "Not available in a Terminal tab.";

export type TerminalTopicDeps = {
  /** Asked per subscription: the tabs open their store after the topics are wired. */
  readonly tabs: () => TerminalTabs;
  readonly capabilities: () => Capabilities;
  /** The stream's coalescing timer; tests pass a manual one. */
  readonly schedule?: Schedule;
};

/**
 * The registry to give the owner of the `thread` topic. A topic has one handler, so the one
 * registered here answers a Terminal tab's id itself and passes every other id to the owner's.
 */
export function withTerminalThreads({
  topics,
  ...deps
}: TerminalTopicDeps & { readonly topics: TopicRegistry }): TopicRegistry {
  return {
    start: (subscription, send) => topics.start(subscription, send),
    register(name, handler) {
      topics.register(name, {
        subscribe: (params, send) => {
          const topic: SyncTopic = params;
          if (topic.topic === "thread" && topic.id.startsWith(PREFIX)) {
            return subscribeTab({ deps, tabId: topic.id.slice(PREFIX.length), send });
          }
          return handler.subscribe(params, send);
        },
      });
    },
  };
}

function statusOf(tab: TerminalTab, running: boolean): ThreadStatus {
  if (running) return { kind: "building" };
  if (tab.status === "error") return { kind: "failed", reason: "The session stopped on an error." };
  return { kind: "idle" };
}

function headerOf(args: {
  readonly tab: TerminalTab;
  readonly running: boolean;
  readonly capabilities: Capabilities;
}): ThreadHeader {
  const { tab, running, capabilities } = args;
  const id = terminalThreadId(tab.id);
  return {
    id,
    shortId: tab.id.slice(0, 8),
    rootId: id,
    parentId: null,
    kind: "head",
    title: tab.title,
    mode: "build",
    lifecycle: "active",
    status: statusOf(tab, running),
    archived: false,
    lastActivityAt: tab.lastActiveAt,
    tags: [],
    tree: { archived: false, harness: tab.harness, capabilities },
    suggestedTags: [],
    pulledFrom: [],
    dependsOn: [],
  };
}

function composerOf(tab: TerminalTab, running: boolean): ComposerState {
  return {
    running,
    busyOptions: ["steer", "followUp"],
    banner: null,
    settings: {
      ...defaultRunSettingsView(),
      model: tab.model ?? null,
      thinkingLevel: tab.thinking ?? null,
    },
  };
}

async function subscribeTab(args: {
  readonly deps: TerminalTopicDeps;
  readonly tabId: TerminalTabId;
  readonly send: (message: ServerMessage) => void;
}): Promise<Unsubscribe> {
  const { deps, tabId, send } = args;
  const tabs = deps.tabs();
  const id = terminalThreadId(tabId);
  const off = { on: false, reason: TREE_ONLY } as const;
  // Forking from a message and Retry go through tree routes.
  const capabilities: Capabilities = { ...deps.capabilities(), fork: off, retry: off };
  const sent = { header: "", composer: "" };
  /** The keys of the cards this subscriber has. A card never changes while it is open. */
  let sentCards: ReadonlySet<string> = new Set();
  let stream: LiveStream | undefined;
  /** The time of the event being handled, so a replayed turn keeps its real length. */
  let at = 0;

  const play = (timed: TimedEvent): void => {
    at = timed.at;
    stream?.handle(timed.event);
  };

  const state = () => {
    const tab = tabs.get(tabId);
    if (tab === undefined) return undefined;
    const running = tabs.session(tabId)?.running ?? false;
    return { header: headerOf({ tab, running, capabilities }), composer: composerOf(tab, running) };
  };

  const keysOf = (cards: readonly AnswerableCard[]) => new Set(cards.map((card) => card.key));

  const pushCards = (): void => {
    const cards = tabs.openCards(tabId);
    const now = keysOf(cards);
    const upsert = cards.filter((card) => !sentCards.has(card.key));
    const remove = [...sentCards].filter((key) => !now.has(key));
    sentCards = now;
    if (upsert.length + remove.length > 0) send({ type: "thread.cards", id, upsert, remove });
  };

  const pushState = (): void => {
    pushCards();
    const now = state();
    if (now === undefined) return;
    const header = JSON.stringify(now.header);
    const composer = JSON.stringify(now.composer);
    if (header !== sent.header) send({ type: "thread.header", id, header: now.header });
    if (composer !== sent.composer) send({ type: "thread.composer", id, composer: now.composer });
    sent.header = header;
    sent.composer = composer;
  };

  const snapshot = (): void => {
    const now = state();
    const session = tabs.session(tabId);
    if (now === undefined || session === undefined) return;
    stream?.dispose();
    const entries = session.transcript();
    sent.header = JSON.stringify(now.header);
    sent.composer = JSON.stringify(now.composer);
    const cards = tabs.openCards(tabId);
    sentCards = keysOf(cards);
    send({
      type: "thread.snapshot",
      id,
      ...now,
      rows: rowsFromEntries({ entries, capabilities }),
      more: false,
      cards,
      forks: [],
      plans: [],
    });
    stream = new LiveStream({
      threadId: id,
      capabilities,
      nextSeq: entries.length,
      saved: entries,
      emit: send,
      clock: () => at,
      ...(deps.schedule === undefined ? {} : { schedule: deps.schedule }),
    });
    for (const timed of session.turnEvents()) play(timed);
  };

  await tabs.live(tabId);
  await tabs.refreshCards(tabId);
  // No await from here on, so no event falls between the snapshot and the listener.
  snapshot();
  const stop = tabs.watch(tabId, (change) => {
    switch (change.kind) {
      case "event":
        play(change);
        if (change.event.type === "turnStarted" || change.event.type === "turnEnded") pushState();
        return;
      case "state":
        pushState();
        return;
      case "reset":
        snapshot();
        return;
      default: {
        const _exhaustive: never = change;
        return _exhaustive;
      }
    }
  });
  return () => {
    stop();
    stream?.dispose();
  };
}
