/**
 * The server's view of background runs (option1-rewrite.md S42a). Hosts report each session's live
 * pi children (`session.children`); a child's `--session` file sits in its run dir, so every new
 * dir is noted under the session key in `bg-runs/`. When the session goes idle, settled runs are
 * copied into the archive. `list` reads a session's runs and marks members whose process is gone.
 */
import { dirname } from "node:path";
import type { PiChild, SessionStatus } from "@pi-canopy/host/protocol/messages";
import type {
  BackgroundMemberFile,
  BackgroundMemberFileResponse,
  BackgroundRunBadge,
  BackgroundRun,
  BackgroundRunKind,
} from "@pi-canopy/shared/background-runs/background-runs";
import type { TranscriptEntry } from "../../port/transcript";
import { MemberStatsCache } from "./member-stats";
import { kindOf, type MultiRun, type RunMember } from "./multi-runs-reader";
import { readMemberFile, readMemberTranscript, runView } from "./run-view";
import { archiveSettled, listRuns, noteRun, type OwnedRun } from "./run-archive";
import { markStale } from "./stale-runs";

/**
 * superpowers saves a member's final status a few ms after its process exits. A member exited
 * this recently still counts as live, so a card read in between does not flash "failed".
 */
export const EXIT_GRACE_MS = 5_000;

export interface BackgroundRunsOptions {
  dataDir: string;
  log: { warn: (fields: object, message: string) => void };
  now?: () => number;
}

export class BackgroundRuns {
  private readonly live = new Map<string, readonly PiChild[]>();
  /** sessionFile → when its process left the live list. */
  private readonly exited = new Map<string, number>();
  /** Per owner, so a note and an archive of the same entry never overlap. */
  private readonly queues = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly stats = new MemberStatsCache();
  /** Live runs per session, as the graph shows them; kept so the graph reads them in sync. */
  private readonly liveBadges = new Map<string, readonly BackgroundRunBadge[]>();
  private readonly listeners = new Set<(sessionKey: string) => void>();
  private readonly regrace = new Map<string, NodeJS.Timeout>();

  constructor(private readonly options: BackgroundRunsOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The runs `sessionKey` started that still have a member running; undefined when none. */
  badges(sessionKey: string): readonly BackgroundRunBadge[] | undefined {
    return this.liveBadges.get(sessionKey);
  }

  /** Calls `listener` with the session key whenever its `badges` change. */
  onBadgesChange(listener: (sessionKey: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Stops the timers that re-read runs after a member's exit grace. */
  dispose(): void {
    for (const timer of this.regrace.values()) clearTimeout(timer);
    this.regrace.clear();
  }

  /** A host's `session.children`: the full list each time. */
  children(sessionKey: string, children: readonly PiChild[]): Promise<void> {
    const before = this.live.get(sessionKey) ?? [];
    const now = this.now();
    const still = new Set(children.map((c) => c.sessionFile));
    for (const child of before) {
      if (child.sessionFile !== undefined && !still.has(child.sessionFile)) {
        this.exited.set(child.sessionFile, now);
      }
    }
    if (children.length === 0) this.live.delete(sessionKey);
    else this.live.set(sessionKey, children);
    const dirs = new Set<string>();
    for (const child of children) {
      if (child.sessionFile !== undefined) dirs.add(dirname(child.sessionFile));
    }
    // A member that just exited still reads as running for EXIT_GRACE_MS (superpowers writes
    // its final status a moment later), so read the runs again once the grace is over.
    if (before.some((child) => child.sessionFile !== undefined && !still.has(child.sessionFile)))
      this.readAfterGrace(sessionKey);
    return this.enqueue(sessionKey, async () => {
      for (const runDir of dirs)
        await noteRun({ dataDir: this.options.dataDir, owner: sessionKey, runDir });
      await this.refreshBadges(sessionKey);
    });
  }

  /** A session's status changed; once idle its settled runs are archived. */
  status(sessionKey: string, status: SessionStatus): Promise<void> {
    if (status !== "idle") return Promise.resolve();
    return this.enqueue(sessionKey, async () => {
      await archiveSettled(this.options.dataDir, sessionKey);
      await this.refreshBadges(sessionKey);
    });
  }

  /** How many pi children `sessionKey` has alive now. */
  liveCount(sessionKey: string): number {
    return this.live.get(sessionKey)?.length ?? 0;
  }

  /** The runs `sessionKey` started, with members whose process is gone marked failed. */
  async list(sessionKey: string): Promise<OwnedRun[]> {
    await this.queues.get(sessionKey);
    const liveFiles = this.liveSessionFiles(sessionKey);
    const runs = await listRuns(this.options.dataDir, sessionKey);
    return runs.map((entry) => ({ ...entry, run: markStale(entry.run, liveFiles) }));
  }

  /** `list` as the card shows it. */
  async views(sessionKey: string): Promise<BackgroundRun[]> {
    const runs = await this.list(sessionKey);
    return Promise.all(runs.map((entry) => runView(entry, this.stats)));
  }

  /** The runs of `sessionKey` that still have a member running, as the port reports them. */
  async liveRuns(sessionKey: string): Promise<LiveRun[]> {
    const runs = await this.list(sessionKey);
    return runs
      .filter((entry) => entry.run.members.some((member) => member.status === "running"))
      .map((entry) => ({
        runId: entry.runId,
        kind: kindOf(entry.run.kind),
        label: labelOf(entry.run),
      }));
  }

  /** One member of one run, or undefined when either is unknown. */
  async member(
    sessionKey: string,
    runId: string,
    key: string,
  ): Promise<{ entry: OwnedRun; member: RunMember } | undefined> {
    const entry = (await this.list(sessionKey)).find((r) => r.runId === runId);
    const member = entry?.run.members.find((m) => m.key === key);
    return entry === undefined || member === undefined ? undefined : { entry, member };
  }

  /** One member's prompt or output, or undefined when the run or the member is unknown. */
  async memberFile(args: {
    readonly sessionKey: string;
    readonly runId: string;
    readonly key: string;
    readonly file: BackgroundMemberFile;
  }): Promise<BackgroundMemberFileResponse | undefined> {
    const found = await this.member(args.sessionKey, args.runId, args.key);
    return found === undefined ? undefined : readMemberFile(found.entry, found.member, args.file);
  }

  /** One member's transcript so far, or undefined when the run or the member is unknown. */
  async memberTranscript(args: {
    readonly sessionKey: string;
    readonly runId: string;
    readonly key: string;
  }): Promise<readonly TranscriptEntry[] | undefined> {
    const found = await this.member(args.sessionKey, args.runId, args.key);
    return found === undefined ? undefined : readMemberTranscript(found.entry, found.member);
  }

  private readAfterGrace(sessionKey: string): void {
    clearTimeout(this.regrace.get(sessionKey));
    const timer = setTimeout(() => {
      this.regrace.delete(sessionKey);
      void this.enqueue(sessionKey, () => this.refreshBadges(sessionKey));
    }, EXIT_GRACE_MS + 100);
    timer.unref();
    this.regrace.set(sessionKey, timer);
  }

  /** Runs inside the session's queue: `list` would wait on the queue it runs in. */
  private async refreshBadges(sessionKey: string): Promise<void> {
    const liveFiles = this.liveSessionFiles(sessionKey);
    const runs = await listRuns(this.options.dataDir, sessionKey);
    const next = runs
      .map((entry) => badgeOf(entry.runId, markStale(entry.run, liveFiles)))
      .filter((badge) => badge !== undefined);
    const before = this.liveBadges.get(sessionKey) ?? [];
    if (JSON.stringify(before) === JSON.stringify(next)) return;
    if (next.length === 0) this.liveBadges.delete(sessionKey);
    else this.liveBadges.set(sessionKey, next);
    for (const listener of this.listeners) listener(sessionKey);
  }

  private liveSessionFiles(sessionKey: string): Set<string> {
    const files = new Set<string>();
    for (const child of this.live.get(sessionKey) ?? []) {
      if (child.sessionFile !== undefined) files.add(child.sessionFile);
    }
    const cutoff = this.now() - EXIT_GRACE_MS;
    for (const [file, at] of this.exited) {
      if (at >= cutoff) files.add(file);
      else this.exited.delete(file);
    }
    return files;
  }

  private enqueue(sessionKey: string, work: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(sessionKey) ?? Promise.resolve();
    const next = previous.then(work).catch((err: unknown) => {
      this.options.log.warn({ err, sessionKey }, "background run bookkeeping failed");
    });
    this.queues.set(sessionKey, next);
    void next.then(() => {
      if (this.queues.get(sessionKey) === next) this.queues.delete(sessionKey);
    });
    return next;
  }
}

/** A run on its owner's graph card while any member runs; undefined once none does. */
function badgeOf(runId: string, run: MultiRun): BackgroundRunBadge | undefined {
  const total = run.members.length;
  const finished = run.members.filter((m) => m.status !== "running").length;
  return total === 0 || finished === total
    ? undefined
    : { runId, kind: kindOf(run.kind), finished, total };
}

export interface LiveRun {
  readonly runId: string;
  readonly kind: BackgroundRunKind;
  readonly label: string;
}

const LABEL_MAX = 80;

/** The run's task as one line for the status line. */
function labelOf(run: MultiRun): string {
  const line = run.task
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  const text = line ?? run.kind;
  return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text;
}
