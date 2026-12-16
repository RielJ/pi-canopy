/**
 * Which session a piece of host code runs for (option1-rewrite.md, "Background work from
 * extensions"). The registry runs every call into a session inside {@link SessionScope.run}; work
 * an extension starts from there (timers, child processes, exit callbacks, the followUp turn)
 * keeps the session key through Node's async context, so the child tracker can tell whose child a
 * new process is. SP17 proved the attribution through the pi SDK.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export class SessionScope {
  private readonly storage = new AsyncLocalStorage<string>();

  run<T>(sessionKey: string, fn: () => T): T {
    return this.storage.run(sessionKey, fn);
  }

  /** The session the calling code runs for, or undefined outside every session call. */
  current(): string | undefined {
    return this.storage.getStore();
  }
}
