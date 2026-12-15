/**
 * What changed in `canopy.sqlite`, told to listeners after the transaction commits. A rolled-back
 * transaction tells nobody. Listeners get one batch per committed transaction, in write order.
 */

export type StoreChangeOp = "insert" | "update" | "delete";

export type StoreChange = {
  readonly table: string;
  /** The row's key as the table's repo spells it, e.g. `canopy.tasks/session/t_1` for a doc. */
  readonly key: string;
  readonly op: StoreChangeOp;
};

export type ChangeListener = (changes: readonly StoreChange[]) => void;

export type ChangeEmitter = {
  /** Returns the unsubscribe function. */
  subscribe(listener: ChangeListener): () => void;
  /** Tells every listener; a listener that throws is reported and does not stop the others. */
  emit(changes: readonly StoreChange[]): void;
};

export function createChangeEmitter({
  onListenerError,
}: {
  onListenerError: (error: unknown) => void;
}): ChangeEmitter {
  const listeners = new Set<ChangeListener>();
  return {
    subscribe(listener) {
      // A wrapper, so subscribing the same function twice gives two independent subscriptions.
      const entry: ChangeListener = (changes) => listener(changes);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
    emit(changes) {
      if (changes.length === 0) return;
      // A snapshot: a listener subscribed during this emit hears from the next batch on.
      for (const listener of Array.from(listeners)) {
        try {
          listener(changes);
        } catch (error) {
          onListenerError(error);
        }
      }
    },
  };
}
