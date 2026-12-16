/**
 * The server's view of background runs (option1-rewrite.md S42a). Hosts report each session's live
 * pi children (`session.children`); a child's `--session` file sits in its run dir, so every new
 * dir is noted under the session key in `bg-runs/`. When the session goes idle, settled runs are
 * copied into the archive. `list` reads a session's runs and marks members whose process is gone.
 */
import { dirname } from "node:path";
import type { PiChild, SessionStatus } from "@pi-canopy/host/protocol/messages";
import type { BackgroundRunView } from "@pi-canopy/shared/background-runs/background-run";
import { MemberStatsCache } from "./member-stats";
import type { RunMember } from "./multi-runs-reader";
import { runView } from "./run-view";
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

  constructor(private readonly options: BackgroundRunsOptions) {
    this.now = options.now ?? Date.now;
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
    return this.enqueue(sessionKey, async () => {
      for (const runDir of dirs)
        await noteRun({ dataDir: this.options.dataDir, owner: sessionKey, runDir });
    });
  }

  /** A session's status changed; once idle its settled runs are archived. */
  status(sessionKey: string, status: SessionStatus): Promise<void> {
    if (status !== "idle") return Promise.resolve();
    return this.enqueue(sessionKey, async () => {
      await archiveSettled(this.options.dataDir, sessionKey);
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
  async views(sessionKey: string): Promise<BackgroundRunView[]> {
    const runs = await this.list(sessionKey);
    return Promise.all(runs.map((entry) => runView(entry, this.stats)));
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
