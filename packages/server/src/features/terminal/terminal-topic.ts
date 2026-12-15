/**
 * Streams a Terminal tab's transcript on the sync `thread` topic (id `terminal:<tabId>`), in the
 * same `thread.value` then `thread.ops` shape a tree thread uses, so the chat page renders both.
 * Ops are Chord deltas between successive views.
 */
import { diffRevisions } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import type { PiThreadView } from "@/features/engine/live/live-doc";
import type { TerminalTabs } from "./terminal-tabs";

export type TerminalRelaySink = {
  value(value: JsonValue): void;
  ops(ops: ReturnType<typeof diffRevisions>): void;
  /** The tab closed; nothing more arrives. */
  retired(): void;
};

export type TerminalRelay = { stop(): void };

function toJson(view: PiThreadView): JsonValue {
  // The view holds pi's message objects (interfaces); a round trip gives the delta its JSON type.
  return JSON.parse(JSON.stringify(view));
}

/**
 * Opens the tab's session when needed, sends its view, then ops after each change. Undefined for
 * a tab that does not exist or is closed.
 */
export async function openTerminalRelay({
  tabs,
  tabId,
  sink,
}: {
  tabs: Pick<TerminalTabs, "get" | "live" | "view" | "watch">;
  tabId: string;
  sink: TerminalRelaySink;
}): Promise<TerminalRelay | undefined> {
  if (tabs.get(tabId) === undefined) return undefined;
  await tabs.live(tabId);
  const first = tabs.view(tabId);
  if (first === undefined) return undefined;
  let sent = toJson(first);
  let stopped = false;
  const unwatch = tabs.watch(tabId, () => {
    if (stopped) return;
    if (tabs.get(tabId) === undefined) {
      stop();
      sink.retired();
      return;
    }
    const view = tabs.view(tabId);
    if (view === undefined) return;
    const next = toJson(view);
    const ops = diffRevisions(sent, next);
    if (ops.length === 0) return;
    sent = next;
    sink.ops(ops);
  });
  const stop = () => {
    stopped = true;
    unwatch();
  };
  sink.value(sent);
  return { stop };
}
