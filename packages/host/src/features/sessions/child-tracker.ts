/**
 * The pi processes each session started (option1-rewrite.md, "Background work from extensions",
 * SP17). Extensions such as superpowers' `plan_multi` start `pi --mode json` children and return
 * at once; their result arrives later as a followUp turn. While such a child lives, the session is
 * not done, and closing it would kill the child (superpowers kills its children on
 * `session_shutdown`). Extensions stay unchanged: the tracker watches Node's `child_process`
 * diagnostics channel instead.
 *
 * The channel fires from the `ChildProcess` constructor, synchronously in the spawning code's
 * async context, so the session is read there ({@link SessionScope}). argv is read on the child's
 * `spawn` event: `spawnargs` is not set yet when the channel fires. A child that fails to start
 * emits `error` instead of `spawn` and is never counted.
 */
import { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { SessionScope } from "./session-scope";

const CHANNEL = "child_process";
/** How often the tracker looks whether the commands that outlived their shell have ended. */
const LEFT_POLL_MS = 5000;
/** The first look at such a command: most groups only finish exiting just after their shell. */
const LEFT_FIRST_LOOK_MS = 200;
/** How long a command gets to stop by itself before it is killed. */
const END_GRACE_MS = 2000;

export interface TrackedChild {
  readonly pid: number;
  readonly sessionKey: string;
  /** The child's `--session <file>`: where its transcript goes, inside its run dir. */
  readonly sessionFile: string | undefined;
}

/**
 * A pi child doing background work: `pi` (or bun or node running pi's cli) with `--mode json`. A dev
 * server from the `service` extension or a shell from `bash` does not hold the session.
 */
export function isPiChild(argv: readonly string[]): boolean {
  const [command, script] = argv;
  if (command === undefined) return false;
  const runsPi =
    basename(command) === "pi" ||
    (["bun", "node"].includes(basename(command)) && script !== undefined && isPiCli(script));
  return runsPi && argAfter(argv, "--mode") === "json";
}

function isPiCli(script: string): boolean {
  return basename(script) === "pi" || /[/\\]pi-coding-agent[/\\]dist[/\\]cli\.js$/.test(script);
}

function argAfter(argv: readonly string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  return at === -1 ? undefined : argv[at + 1];
}

/**
 * Whether `argv` runs one of `commands`. The machine queue can wrap a command as a quoted argument
 * of its own (`clashing-commands.ts`), so quotes and backslashes do not count.
 */
export function runsCommand(argv: readonly string[], commands: Iterable<string>): boolean {
  const bare = (text: string) => text.replaceAll(/['"\\]/g, "");
  const line = bare(argv.join(" "));
  return [...commands].some((command) => command.trim() !== "" && line.includes(bare(command)));
}

/** A shell command of a session, by the process group its shell leads. */
type Command = { readonly sessionKey: string; readonly startedAt: number };

/** Sends `signal` to a process group; 0 only asks. False when nothing in it lives. */
function signalGroup(leader: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-leader, signal);
  } catch {
    return false;
  }
}

export class ChildTracker {
  private readonly live = new Map<number, TrackedChild>();
  /** Every live child process with its session, pi or not. */
  private readonly processes = new Map<ChildProcess, string>();
  /** The live shells of `bash` calls and when each started. One can outlive its call. */
  private readonly shells = new Map<ChildProcess, Command>();
  /**
   * Commands whose shell exited before them (`cmd &`), by process group. pi starts each shell as
   * the leader of a group, and what it started stays in that group.
   */
  private readonly left = new Map<number, Command>();
  private leftPoll: ReturnType<typeof setInterval> | undefined;
  private leftFirstLook: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly scope: SessionScope,
    /** A session's count of live pi children changed. */
    private readonly onChange: (sessionKey: string) => void,
    /** The commands of the session's `bash` calls that run now. */
    private readonly commandsOf: (sessionKey: string) => Iterable<string> = () => [],
    /** A `bash` command of the session started or ended; one that outlives its shell still runs. */
    private readonly onCommands: (sessionKey: string) => void = () => {},
  ) {
    subscribe(CHANNEL, this.listener);
  }

  /** Live pi children the session started. */
  count(sessionKey: string): number {
    let n = 0;
    for (const child of this.live.values()) if (child.sessionKey === sessionKey) n += 1;
    return n;
  }

  children(sessionKey: string): TrackedChild[] {
    return [...this.live.values()].filter((child) => child.sessionKey === sessionKey);
  }

  /** Whether any child process the session started still runs: a command, a dev server, a pi. */
  hasProcess(sessionKey: string): boolean {
    return [...this.processes.values()].includes(sessionKey) || this.leftOf(sessionKey).length > 0;
  }

  /** How long each `bash` command of the session that still runs has been running. */
  commandAges(sessionKey: string): number[] {
    return [...this.shells.values(), ...this.leftOf(sessionKey).map(([, command]) => command)]
      .filter((command) => command.sessionKey === sessionKey)
      .map(({ startedAt }) => Math.max(0, Date.now() - startedAt));
  }

  /** Ends the `bash` commands of the session that still run, and waits until they are gone. */
  async endCommands(sessionKey: string): Promise<void> {
    const running = [...this.shells].flatMap(([{ pid }, command]) =>
      pid !== undefined && command.sessionKey === sessionKey ? [pid] : [],
    );
    let groups = [...running, ...this.leftOf(sessionKey).map(([leader]) => leader)];
    for (const leader of groups) signalGroup(leader, "SIGTERM");
    const until = Date.now() + END_GRACE_MS;
    for (;;) {
      groups = groups.filter((leader) => signalGroup(leader, 0));
      if (groups.length === 0 || Date.now() >= until) break;
      await sleep(20);
    }
    for (const leader of groups) signalGroup(leader, "SIGKILL");
    this.dropEnded();
  }

  private leftOf(sessionKey: string): [number, Command][] {
    this.dropEnded();
    return [...this.left].filter(([, command]) => command.sessionKey === sessionKey);
  }

  /** Keeps a command whose shell exited; false when nothing of it still runs. */
  private keepLeft(leader: number, command: Command): boolean {
    if (!signalGroup(leader, 0)) return false;
    this.left.set(leader, command);
    clearTimeout(this.leftFirstLook);
    this.leftFirstLook = setTimeout(() => this.dropEnded(), LEFT_FIRST_LOOK_MS).unref();
    // The system can give the number of an ended group to another one, so it is not kept for long.
    this.leftPoll ??= setInterval(() => this.dropEnded(), LEFT_POLL_MS).unref();
    return true;
  }

  /** Forgets the commands that ended since the last look, and says so. */
  dropEnded(): void {
    const ended = new Set<string>();
    for (const [leader, { sessionKey }] of this.left) {
      if (signalGroup(leader, 0)) continue;
      this.left.delete(leader);
      ended.add(sessionKey);
    }
    if (this.left.size === 0) {
      clearInterval(this.leftPoll);
      this.leftPoll = undefined;
    }
    for (const sessionKey of ended) this.onCommands(sessionKey);
  }

  dispose(): void {
    clearInterval(this.leftPoll);
    clearTimeout(this.leftFirstLook);
    unsubscribe(CHANNEL, this.listener);
  }

  private readonly listener = (message: unknown): void => {
    // Read the session here: in the `spawn` callback the store is no longer the spawner's.
    const sessionKey = this.scope.current();
    if (sessionKey === undefined) return;
    const child = childOf(message);
    if (child === undefined) return;
    child.once("spawn", () => {
      this.processes.set(child, sessionKey);
      if (runsCommand(child.spawnargs, this.commandsOf(sessionKey))) {
        this.shells.set(child, { sessionKey, startedAt: Date.now() });
        this.onCommands(sessionKey);
      }
      child.once("exit", () => {
        this.processes.delete(child);
        const command = this.shells.get(child);
        this.shells.delete(child);
        if (command === undefined) return;
        if (child.pid !== undefined && this.keepLeft(child.pid, command)) return;
        this.onCommands(sessionKey);
      });
      const { pid } = child;
      if (pid === undefined || !isPiChild(child.spawnargs)) return;
      const tracked = { pid, sessionKey, sessionFile: argAfter(child.spawnargs, "--session") };
      this.live.set(pid, tracked);
      this.onChange(sessionKey);
      child.once("exit", () => {
        if (this.live.get(pid) !== tracked) return;
        this.live.delete(pid);
        this.onChange(sessionKey);
      });
    });
  };
}

function childOf(message: unknown): ChildProcess | undefined {
  if (typeof message !== "object" || message === null || !("process" in message)) return undefined;
  return message.process instanceof ChildProcess ? message.process : undefined;
}
