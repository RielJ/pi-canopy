/**
 * The `thread` topic for transcripts that are no tree's node. A topic has one handler, so the
 * registry returned here answers the ids that start with `prefix` itself and passes every other id
 * to the owner's handler. Give it to the owner of the topic.
 */
import type { ServerMessage, SyncTopic } from "@pi-canopy/shared/sync/sync";
import type { TopicRegistry, Unsubscribe } from "./topics";

export function withPrefixedThreads({
  topics,
  prefix,
  subscribe,
}: {
  readonly topics: TopicRegistry;
  readonly prefix: string;
  /** `key`: the id without the prefix. */
  readonly subscribe: (args: {
    readonly key: string;
    readonly send: (message: ServerMessage) => void;
  }) => Promise<Unsubscribe>;
}): TopicRegistry {
  return {
    start: (subscription, send) => topics.start(subscription, send),
    register(name, handler) {
      topics.register(name, {
        subscribe: (params, send) => {
          const topic: SyncTopic = params;
          if (topic.topic === "thread" && topic.id.startsWith(prefix)) {
            return subscribe({ key: topic.id.slice(prefix.length), send });
          }
          return handler.subscribe(params, send);
        },
      });
    },
  };
}
