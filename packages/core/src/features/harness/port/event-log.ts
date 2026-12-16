import type { HarnessEvent } from "./events";
import type { Harness } from "./harness";
import type { SessionId } from "./ids";

export function hasType<T extends HarnessEvent["type"]>(
  event: HarnessEvent,
  type: T,
): event is Extract<HarnessEvent, { type: T }> {
  return event.type === type;
}

/**
 * Records a session's events and lets a test wait for one. Waits on events, not on time, so the
 * same test runs against the fake (microtasks) and a real harness (seconds).
 */
export class EventLog {
  readonly events: HarnessEvent[] = [];
  private readonly waiters = new Set<{
    match: (event: HarnessEvent) => boolean;
    resolve: (event: HarnessEvent) => void;
  }>();
  readonly unsubscribe: () => void;

  constructor(args: { readonly harness: Harness; readonly sessionId: SessionId }) {
    const subscribed = args.harness.subscribe({
      sessionId: args.sessionId,
      listener: (event) => this.push(event),
    });
    if (!subscribed.ok)
      throw new Error(`EventLog: cannot subscribe to ${args.sessionId}: ${subscribed.error.kind}`);
    this.unsubscribe = subscribed.value;
  }

  /** The first event (already seen or still to come) that matches. */
  waitFor<T extends HarnessEvent["type"]>(
    type: T,
    match: (event: Extract<HarnessEvent, { type: T }>) => boolean = () => true,
  ): Promise<Extract<HarnessEvent, { type: T }>> {
    const isMatch = (event: HarnessEvent): event is Extract<HarnessEvent, { type: T }> =>
      hasType(event, type) && match(event);
    const seen = this.events.find(isMatch);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve) => {
      const waiter = {
        match: isMatch,
        resolve: (event: HarnessEvent) => {
          if (isMatch(event)) resolve(event);
        },
      };
      this.waiters.add(waiter);
    });
  }

  ofType<T extends HarnessEvent["type"]>(type: T): Extract<HarnessEvent, { type: T }>[] {
    return this.events.filter((event) => hasType(event, type));
  }

  private push(event: HarnessEvent): void {
    this.events.push(event);
    // Deleting from a Set while iterating it is safe.
    for (const waiter of this.waiters) {
      if (waiter.match(event)) {
        this.waiters.delete(waiter);
        waiter.resolve(event);
      }
    }
  }
}
