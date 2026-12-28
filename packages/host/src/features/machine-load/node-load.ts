/**
 * Keeps one node's heavy commands within the machine's slots (`machine-slots.ts`).
 *
 * - A node holds what its heaviest call needs, however many it runs. pi starts the calls of a
 *   message only after `tool_call` ran for all of them, so a call that waited for a second slot
 *   would wait for a sibling that cannot start.
 * - A node that needs more gives back what it has first. Two nodes that each kept a slot while they
 *   waited for all of them would wait for each other.
 * - For the same reason a slot is given back while an approval card is open ({@link NodeLoad.idle}).
 * - Extensions run commands of their own too, beside the calls ({@link NodeLoad.borrow}). They count
 *   as one more call of the node: with a slot of their own, an edit that waits for its check would
 *   wait for a sibling call that holds the slot and cannot start.
 * - `bash-handover` answers a long command early and leaves it running. The command therefore starts
 *   by writing its shell's pid, and the slot is held until that shell has ended.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { heaviest, type Load } from "./heavy-commands";
import type { HeldSlots, MachineSlots } from "./machine-slots";

/**
 * After this the command runs without a slot: a stuck holder must not stop the others. Long enough
 * for a queue of full test runs, which would otherwise all start together at the end of the wait.
 */
const MAX_WAIT_MS = 60 * 60_000;
const SHELL_POLL_MS = 1_000;
const SHORT_WAIT_MS = 1_000;

export interface NodeLoadOptions {
  slots: MachineSlots;
  maxWaitMs?: number;
  shellPollMs?: number;
  /** Called when the node starts and stops waiting for a slot; not for a wait under a second. */
  onQueue?: (isWaiting: boolean) => void;
}

export interface Waited {
  ms: number;
  /** False when the wait ended without the slots: too long, or stopped. */
  got: boolean;
  /** Set when a timing was refused: the node's own background services that still run. */
  services?: readonly string[];
}

interface Call {
  load: Load;
  /** A command of an extension; it runs while calls wait for an approval. */
  isBorrowed?: true;
  pidFile?: string;
  timer?: NodeJS.Timeout;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `work`'s answer, or undefined as soon as `signal` aborts. */
async function orAbort<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  if (signal === undefined) return work;
  const aborted = Promise.withResolvers<undefined>();
  const stop = () => aborted.resolve(undefined);
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export class NodeLoad {
  private readonly calls = new Map<string, Call>();
  private held: HeldSlots | undefined;
  private folder: Promise<string> | undefined;
  private nextFile = 0;
  private nextBorrow = 0;
  /** Open approval cards. */
  private idling = 0;
  /** Commands of extensions that hold or wait for a slot. */
  private readonly borrowed = new Set<Promise<unknown>>();
  /** Names of background services among them, by borrow id. */
  private readonly services = new Map<string, string>();
  private readonly closing = new AbortController();
  /** One change of `held` at a time: two at once would each take a slot, and one would be lost. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: NodeLoadOptions) {}

  /**
   * Waits for what `load` needs unless the node has it. Refuses a timing while a background service
   * of this node runs: only the node can stop it, and it cannot while it waits here.
   */
  async start(toolCallId: string, load: Load, signal: AbortSignal | undefined): Promise<Waited> {
    if (load === "quiet" && this.services.size > 0) {
      return { ms: 0, got: false, services: [...this.services.values()] };
    }
    // A timing must not run beside a check of its own node. Those never wait for this call.
    if (load === "quiet") await orAbort(Promise.all(this.borrowed), signal);
    this.calls.set(toolCallId, { load });
    return this.hold(signal);
  }

  /**
   * Waits like {@link start}, for a command an extension runs itself. Call the answer at its end.
   * `service` names a command that goes on in the background after its tool call.
   */
  async borrow(load: Load, signal: AbortSignal | undefined, service?: string): Promise<() => void> {
    this.nextBorrow += 1;
    const id = `borrow-${this.nextBorrow}`;
    const ended = Promise.withResolvers<void>();
    this.borrowed.add(ended.promise);
    if (service !== undefined) this.services.set(id, service);
    const end = () => {
      this.borrowed.delete(ended.promise);
      this.services.delete(id);
      ended.resolve();
      void this.drop(id);
    };
    this.calls.set(id, { load, isBorrowed: true });
    await this.hold(signal);
    return end;
  }

  /** `command` with its shell's pid written first, for a call that {@link start} let through. */
  async tracked(toolCallId: string, command: string): Promise<string> {
    const call = this.calls.get(toolCallId);
    if (call === undefined) return command;
    try {
      this.folder ??= mkdtemp("/tmp/canopy-");
      this.nextFile += 1;
      call.pidFile = join(await this.folder, String(this.nextFile));
      return `echo $$ >${call.pidFile}; ${command}`;
    } catch {
      return command;
    }
  }

  /** The tool call ended. Its shell may still run. */
  async end(toolCallId: string): Promise<void> {
    const call = this.calls.get(toolCallId);
    if (call === undefined || call.timer !== undefined) return;
    const pid = await this.shellOf(call);
    if (this.closing.signal.aborted) return;
    if (pid === undefined || !isAlive(pid)) {
      // Not awaited: a check of this node may be queued before it, and the run must go on.
      void this.drop(toolCallId);
      return;
    }
    call.timer = setInterval(() => {
      if (!isAlive(pid)) void this.drop(toolCallId);
    }, this.options.shellPollMs ?? SHELL_POLL_MS);
    call.timer.unref();
  }

  /** Runs `wait`, which can take hours, with only what the node's running commands need. */
  async idle<T>(signal: AbortSignal | undefined, wait: () => Promise<T>): Promise<T> {
    if (this.held === undefined) return wait();
    this.idling += 1;
    try {
      await this.fit();
      return await wait();
    } finally {
      this.idling -= 1;
      if (this.calls.size > 0) await this.hold(signal);
    }
  }

  /** The session closes: its commands stop with it. */
  async close(): Promise<void> {
    this.closing.abort();
    for (const call of this.calls.values()) clearInterval(call.timer);
    this.calls.clear();
    await this.giveBack();
    const folder = await this.folder?.catch(() => undefined);
    if (folder !== undefined) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }

  /** What the node's calls need together. While a card is open, only the running ones count. */
  private needed(): Load | undefined {
    const calls = [...this.calls.values()].filter(
      (call) => this.idling === 0 || call.isBorrowed === true || call.timer !== undefined,
    );
    return heaviest(calls.map((call) => call.load));
  }

  private inTurn<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job);
    this.queue = next.catch(() => {});
    return next;
  }

  private async hold(callSignal: AbortSignal | undefined): Promise<Waited> {
    const from = Date.now();
    const { signal: closing } = this.closing;
    const signal = callSignal === undefined ? closing : AbortSignal.any([callSignal, closing]);
    const got = await orAbort(
      this.inTurn(() => this.take(signal)),
      signal,
    );
    return { ms: Date.now() - from, got: got === true };
  }

  /** Answers whether the node has what its calls need. */
  private async take(signal: AbortSignal): Promise<boolean> {
    const load = this.needed();
    const has = this.held?.load;
    if (load === undefined || (has !== undefined && heaviest([has, load]) === has)) return true;
    if (signal.aborted) return false;
    await this.release();
    const { onQueue } = this.options;
    let isTold = false;
    const tell = setTimeout(() => {
      isTold = true;
      onQueue?.(true);
    }, SHORT_WAIT_MS);
    const held = await this.options.slots
      .take({ load, signal, maxWaitMs: this.options.maxWaitMs ?? MAX_WAIT_MS })
      .finally(() => {
        clearTimeout(tell);
        if (isTold) onQueue?.(false);
      });
    // The session closed or the last call ended while this one waited.
    if (this.closing.signal.aborted || this.calls.size === 0) await held?.release();
    else this.held = held;
    return held !== undefined;
  }

  private async drop(toolCallId: string): Promise<void> {
    clearInterval(this.calls.get(toolCallId)?.timer);
    this.calls.delete(toolCallId);
    await this.fit();
  }

  /** Gives back what the node's calls no longer need. */
  private async fit(): Promise<void> {
    await this.inTurn(async () => {
      const load = this.needed();
      if (load === undefined) return this.release();
      // The suite or timing ended and a smaller command still runs: let the others go on.
      if (load === "part" && this.held !== undefined && this.held.load !== "part") {
        const { held } = this;
        this.held = { ...held, load: "part" };
        await held.toPart();
      }
    });
  }

  private giveBack(): Promise<void> {
    return this.inTurn(() => this.release());
  }

  private async release(): Promise<void> {
    const { held } = this;
    this.held = undefined;
    await held?.release();
  }

  private async shellOf(call: Call): Promise<number | undefined> {
    if (call.pidFile === undefined) return undefined;
    const text = await readFile(call.pidFile, "utf8").catch(() => "");
    await rm(call.pidFile, { force: true }).catch(() => {});
    const pid = Number.parseInt(text, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  }
}
