/**
 * The topic registry: what a `subscribe` message reaches. A topic's owner registers it once, with
 * a `subscribe` that starts sending and returns the function that stops it. The socket
 * (`feature.ts`) knows no topic; CP6 registers the real ones.
 */
import type { ServerMessage, SyncTopic } from "@pi-canopy/shared/sync/sync";

export type TopicName = SyncTopic["topic"];

/** The subscription message of topic `N`: its name and params. */
export type TopicParams<N extends TopicName> = Extract<SyncTopic, { topic: N }>;

/** Stops one subscription. Called at most once, on `unsubscribe`, a re-subscribe, or disconnect. */
export type Unsubscribe = () => void;

export type TopicHandler<N extends TopicName> = {
  /**
   * Starts a subscription: send its first message (a snapshot) and later ones through `send`.
   * A throw or rejection answers the client with an `internal` error and starts nothing.
   * `send` after the client left does nothing.
   */
  subscribe(
    params: TopicParams<N>,
    send: (message: ServerMessage) => void,
  ): Unsubscribe | Promise<Unsubscribe>;
};

export type TopicRegistry = {
  register<N extends TopicName>(name: N, handler: TopicHandler<N>): void;
  /** Starts `subscription`, or returns undefined when no handler is registered for its topic. */
  start(
    subscription: SyncTopic,
    send: (message: ServerMessage) => void,
  ): Promise<Unsubscribe> | undefined;
};

function isTopic<N extends TopicName>(
  subscription: SyncTopic,
  name: N,
): subscription is TopicParams<N> {
  return subscription.topic === name;
}

export function createTopicRegistry(): TopicRegistry {
  const handlers = new Map<TopicName, TopicHandler<TopicName>>();
  return {
    register(name, handler) {
      if (handlers.has(name)) throw new Error(`sync topic already registered: ${name}`);
      handlers.set(name, {
        subscribe: (subscription, send) => {
          if (!isTopic(subscription, name)) throw new Error(`not a ${name} subscription`);
          return handler.subscribe(subscription, send);
        },
      });
    },
    start(subscription, send) {
      const handler = handlers.get(subscription.topic);
      if (handler === undefined) return undefined;
      return Promise.resolve().then(() => handler.subscribe(subscription, send));
    },
  };
}
