/**
 * Keeps one node's heavy commands within the machine's slots (`machine-slots.ts`).
 *
 * - A node holds what its heaviest call needs, however many it runs. pi starts the calls of a
 *   message only after `tool_call` ran for all of them, so a call that waited for a second slot
 *   would wait for a sibling that cannot start.
 * - A node that needs more gives back what it has first. Two nodes that each kept a slot while they
 *   waited for all of them would wait for each other.
 * - For the same reason a slot is given back while an approval card is open ({@link NodeLoad.idle}).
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

export interface NodeLoadOptions {
  slots: MachineSlots;
  maxWaitMs?: number;
  shellPollMs?: number;
}

export interface Waited {
  ms: number;
  /** False when the wait ended without the slots: too long, or stopped. */
  got: boolean;
}

interface Call {
  load: Load;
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

export class NodeLoad {
  private readonly calls = new Map<string, Call>();
  private held: HeldSlots | undefined;
  private folder: Promise<string> | undefined;
  private nextFile = 0;
  private closed = false;

  constructor(private readonly options: NodeLoadOptions) {}

  /** Waits for what `load` needs unless the node has it. */
  async start(toolCallId: string, load: Load, signal: AbortSignal | undefined): Promise<Waited> {
    this.calls.set(toolCallId, { load });
    return this.hold(signal);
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
    if (this.closed) return;
    if (pid === undefined || !isAlive(pid)) return this.drop(toolCallId);
    call.timer = setInterval(() => {
      if (!isAlive(pid)) void this.drop(toolCallId);
    }, this.options.shellPollMs ?? SHELL_POLL_MS);
    call.timer.unref();
  }

  /** Runs `wait`, which can take hours, without a slot unless a command of this node is running. */
  async idle<T>(signal: AbortSignal | undefined, wait: () => Promise<T>): Promise<T> {
    const isRunning = [...this.calls.values()].some((call) => call.timer !== undefined);
    if (this.held === undefined || isRunning) return wait();
    await this.giveBack();
    try {
      return await wait();
    } finally {
      if (this.calls.size > 0) await this.hold(signal);
    }
  }

  /** The session closes: its commands stop with it. */
  async close(): Promise<void> {
    this.closed = true;
    for (const call of this.calls.values()) clearInterval(call.timer);
    this.calls.clear();
    await this.giveBack();
    const folder = await this.folder?.catch(() => undefined);
    if (folder !== undefined) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }

  /** What the node's calls need together. */
  private needed(): Load | undefined {
    return heaviest([...this.calls.values()].map((call) => call.load));
  }

  private async hold(signal: AbortSignal | undefined): Promise<Waited> {
    const load = this.needed();
    const has = this.held?.load;
    if (load === undefined || (has !== undefined && heaviest([has, load]) === has)) {
      return { ms: 0, got: true };
    }
    await this.giveBack();
    const from = Date.now();
    const held = await this.options.slots.take({
      load,
      signal,
      maxWaitMs: this.options.maxWaitMs ?? MAX_WAIT_MS,
    });
    // The session closed or the last call ended while this one waited.
    if (this.closed || this.calls.size === 0) await held?.release();
    else this.held = held;
    return { ms: Date.now() - from, got: held !== undefined };
  }

  private async drop(toolCallId: string): Promise<void> {
    clearInterval(this.calls.get(toolCallId)?.timer);
    this.calls.delete(toolCallId);
    const load = this.needed();
    if (load === undefined) return this.giveBack();
    // The suite or timing ended and a smaller command still runs: let the others go on.
    if (load === "part" && this.held !== undefined && this.held.load !== "part") {
      const { held } = this;
      this.held = { ...held, load: "part" };
      await held.toPart();
    }
  }

  private async giveBack(): Promise<void> {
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
