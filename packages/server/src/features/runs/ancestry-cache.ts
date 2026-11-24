/**
 * §12.4 Behind dep: caches `git merge-base --is-ancestor <head> <start>` answers per
 * (head, start) pair, so status derivation stays synchronous.
 *
 * - Every thread that asks while a check runs is notified when it settles.
 * - An unknown answer (git could not tell, e.g. a spawn failure under load) is not
 *   cached. The asking threads are notified after `retryDelayMs` and the next ask
 *   runs git again. After `maxAttempts` unknown answers the pair settles on
 *   "contained", so a broken repo never shows a false Behind dep.
 */

/** `true`: head is in start. `false`: it is not. `undefined`: git could not tell. */
export type AncestryCheck = (input: {
  readonly repoPath: string;
  readonly head: string;
  readonly start: string;
}) => Promise<boolean | undefined>;

export interface AncestryCache {
  /** The cached answer, or `pending` while git runs; `threadId` is notified when it settles. */
  contained(input: {
    readonly repoPath: string;
    readonly head: string;
    readonly start: string;
    readonly threadId: string;
  }): boolean | "pending";
  /** The thread is gone: stop notifying it. */
  forget(threadId: string): void;
  /** Cancel pending retries. */
  dispose(): void;
}

const DEFAULT_RETRY_DELAY_MS = 1000;
const DEFAULT_MAX_ATTEMPTS = 3;

export function createAncestryCache({
  check,
  notify,
  onError,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
}: {
  readonly check: AncestryCheck;
  readonly notify: (threadId: string) => void;
  readonly onError: (err: unknown, threadId: string) => void;
  readonly retryDelayMs?: number;
  readonly maxAttempts?: number;
}): AncestryCache {
  const answers = new Map<string, boolean>();
  const waiters = new Map<string, Set<string>>();
  const attempts = new Map<string, number>();
  const retries = new Set<ReturnType<typeof setTimeout>>();

  function settle(key: string): Set<string> {
    const waiting = waiters.get(key) ?? new Set<string>();
    waiters.delete(key);
    return waiting;
  }

  function run(
    key: string,
    input: { readonly repoPath: string; readonly head: string; readonly start: string },
    threadId: string,
  ): void {
    attempts.set(key, (attempts.get(key) ?? 0) + 1);
    check(input)
      .then((contained) => {
        const tries = attempts.get(key) ?? 0;
        if (contained === undefined && tries < maxAttempts) {
          const waiting = settle(key);
          const timer = setTimeout(() => {
            retries.delete(timer);
            for (const id of waiting) notify(id);
          }, retryDelayMs);
          retries.add(timer);
          return;
        }
        answers.set(key, contained ?? true);
        attempts.delete(key);
        for (const id of settle(key)) notify(id);
      })
      .catch((err: unknown) => {
        settle(key);
        onError(err, threadId);
      });
  }

  return {
    contained({ repoPath, head, start, threadId }) {
      const key = `${head} ${start}`;
      const known = answers.get(key);
      if (known !== undefined) return known;
      const waiting = waiters.get(key);
      if (waiting !== undefined) {
        waiting.add(threadId);
        return "pending";
      }
      waiters.set(key, new Set([threadId]));
      run(key, { repoPath, head, start }, threadId);
      return "pending";
    },
    forget(threadId) {
      for (const waiting of waiters.values()) waiting.delete(threadId);
    },
    dispose() {
      for (const timer of retries) clearTimeout(timer);
      retries.clear();
    },
  };
}
