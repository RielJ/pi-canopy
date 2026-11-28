/** A fake `ThreadProjection` over fixed threads, for view tests that need no Harness. */
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { IDLE_RUNTIME } from "../lifecycle/derive-status";
import type { ProjectedThread, ThreadProjection } from "./projection";

export function fakeDoc(overrides: Partial<ThreadDoc>): ThreadDoc {
  return {
    kind: "fork",
    title: "t",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...overrides,
  };
}

/** Durable ids are positive safe integers. */
function isConversationId(value: number): value is ConversationId {
  return Number.isSafeInteger(value) && value > 0;
}

export function fakeThread(
  id: string,
  overrides: Partial<ThreadDoc> = {},
  { messageCount = 1, lastActivityAt = 0 }: { messageCount?: number; lastActivityAt?: number } = {},
): ProjectedThread {
  const conversationId = Number(id.replace(/\D/g, "")) || 1;
  if (!isConversationId(conversationId)) throw new Error(`not a conversation id: ${id}`);
  return {
    id,
    conversationId,
    doc: fakeDoc(overrides),
    messageCount,
    lastActivityAt,
    model: undefined,
  };
}

/** Every thread is idle unless `statuses` names it. */
export function fakeProjection(
  threads: readonly ProjectedThread[],
  statuses: Readonly<Record<string, ThreadStatus>> = {},
): ThreadProjection {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const idle: ThreadStatus = { kind: "idle" };
  return {
    ready: async () => undefined,
    thread: (id) => byId.get(id),
    threads: () => threads,
    status: (id) => (byId.has(id) ? (statuses[id] ?? idle) : undefined),
    runtime: () => IDLE_RUNTIME,
    subscribe: () => () => undefined,
    setRuntimeSource: () => undefined,
    runtimeReady: async () => undefined,
    forkGroups: () => [],
    forkGroup: () => undefined,
    runtimeChanged: () => undefined,
    track: async () => undefined,
    stop: () => undefined,
  };
}
