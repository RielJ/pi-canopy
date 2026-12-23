/**
 * The ⋯ menu's update: builds the repo's local `main` into a release with the repo's own
 * `scripts/release.sh main` (a release has no `.git`), which swaps `current` and sends this server
 * SIGUSR2; the server then restarts onto the new release once its tool calls finish.
 *
 * Offered only in a supervised production release that knows its repo (`PI_CANOPY_REPO`, set by
 * `scripts/run-release.sh`). Single-flight: one `release.sh` at a time. The state lives in
 * `<dataDir>/update.json`, so the restart it ends in does not lose it; the output goes to
 * `<dataDir>/update.log`.
 *
 * It also builds on its own: once `main` has had no new commit for {@link QUIET_MS}, the same script
 * builds it without the restart. The server moves onto a finished build when a page is loaded
 * (`switchIfBuilt`), so a refresh is the update and an open page never changes by itself.
 */
import { spawn } from "node:child_process";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { UpdateStatus } from "@pi-canopy/shared/devices/server-update";
import type { Logger } from "pino";
import { readReleaseInfo } from "@/features/status/build-info";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";
import { commitsBehind, readMain, UPDATE_REF } from "./repo-main";
import {
  IDLE,
  logTail,
  pidAlive,
  readUpdateRecord,
  settleRecord,
  type UpdateRecord,
  updateFiles,
  writeUpdateRecord,
} from "./update-file";

/** How long `main` must be without a new commit before it is built: agents commit in bursts. */
export const QUIET_MS = 60_000;

/** A restart asked for by a request waits this long, so its answer leaves before the server does. */
const ANSWER_MS = 250;

/** The env var `scripts/run-release.sh` sets to the repo it lives in. */
export const REPO_ENV = "PI_CANOPY_REPO";

/** Whether this server may update itself, and from which repo onto which running sha. */
export type UpdateAvailability =
  | { readonly available: false; readonly reason: string }
  | { readonly available: true; readonly repo: string; readonly running: string };

export function updateAvailability({
  env,
  supervised,
  running,
}: {
  env: NodeJS.ProcessEnv;
  supervised: boolean;
  /** The `sha=` of the running release's `RELEASE`, or null in a working tree. */
  running: string | null;
}): UpdateAvailability {
  const repo = env[REPO_ENV];
  if (env.NODE_ENV !== "production" || running === null) {
    return { available: false, reason: "Not a release: updates run only under `just canopy`." };
  }
  if (repo === undefined || repo === "") {
    return {
      available: false,
      reason: `${REPO_ENV} is not set: restart the server with \`just canopy\`.`,
    };
  }
  if (!supervised) {
    return {
      available: false,
      reason: "No recipe would start this server again: restart it with `just canopy`.",
    };
  }
  return { available: true, repo, running };
}

/** Starts `release.sh`; returns its pid and a promise of its exit code (null when killed). */
export type SpawnRelease = (options: {
  script: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  log: string;
}) => Promise<{ pid: number; exited: Promise<number | null> }>;

/** A detached child that survives this server's restart, writing to `log`. */
export const spawnDetached: SpawnRelease = async ({ script, args, cwd, env, log }) => {
  const out = await open(log, "w");
  try {
    const child = spawn(script, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", out.fd, out.fd],
    });
    const exited = new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("exit", (code) => resolve(code));
    });
    child.unref();
    const pid = child.pid;
    if (pid === undefined) {
      await exited;
      throw new Error(`could not start ${script}`);
    }
    return { pid, exited };
  } finally {
    await out.close();
  }
};

export type StartResult =
  | { readonly kind: "started"; readonly status: UpdateStatus }
  | { readonly kind: "running" }
  | { readonly kind: "unavailable"; readonly reason: string };

export type UpdateService = {
  /** Settles the record an earlier server left (see `settleRecord`). Call once at startup. */
  readonly init: () => Promise<void>;
  readonly status: () => Promise<UpdateStatus>;
  readonly start: () => Promise<StartResult>;
  /** Builds `main` if it is new and quiet, without a restart. Does nothing while anything builds. */
  readonly buildInBackground: () => Promise<void>;
  /** Restarts if `current` is a newer build than this server. True while a restart is due. */
  readonly switchIfBuilt: () => Promise<boolean>;
};

export function createUpdateService({
  dataDir,
  availability,
  env = process.env,
  spawnRelease = spawnDetached,
  isAlive = pidAlive,
  now = Date.now,
  onBuilt = () => {},
  log,
}: {
  dataDir: string;
  availability: UpdateAvailability;
  env?: NodeJS.ProcessEnv;
  spawnRelease?: SpawnRelease;
  isAlive?: (pid: number) => boolean;
  now?: () => number;
  /** Runs when `release.sh` exits 0. `release.sh` already sent SIGUSR2; this is the fallback. */
  onBuilt?: () => void;
  log?: Pick<Logger, "info" | "warn">;
}): UpdateService {
  const files = updateFiles(dataDir);
  const currentRelease = join(dataDir, "current", "RELEASE");
  let record: UpdateRecord = IDLE;
  let starting = false;
  /** Whether this server started the running `release.sh` and so hears it exit. */
  let watching = false;
  let settling: Promise<void> | undefined;

  async function save(next: UpdateRecord): Promise<void> {
    record = next;
    await writeUpdateRecord(files.json, next);
  }

  async function failed(target: string, startedAt: string): Promise<void> {
    const tail = await logTail(files.log);
    await save({
      job: {
        state: "failed",
        target,
        startedAt,
        error: tail === "" ? "release.sh failed without output." : tail,
      },
    });
  }

  /**
   * A build an earlier server started ends without telling this one: nothing here holds its exit.
   * Once its child is gone, `current` says how it ended. `release.sh` signals the server after the
   * swap, so a finished build can be seen here just before the restart; that one must not be
   * recorded as failed, or the restarted server would show a failure for the release it runs.
   */
  async function settleUnwatched(): Promise<void> {
    const job = record.job;
    if (watching || job.state !== "building") return;
    if (record.pid !== undefined && isAlive(record.pid)) return;
    const current = await readReleaseInfo(currentRelease);
    if (current?.sha !== job.target) {
      log?.warn({ target: job.target }, "update: a build this server did not start failed");
      await failed(job.target, job.startedAt);
      return;
    }
    log?.info({ target: job.target }, "update: a build this server did not start is done");
    if (record.background === true) {
      await save(IDLE);
      return;
    }
    await save({
      job: { state: "restarting", target: job.target, startedAt: job.startedAt },
      ...(record.from === undefined ? {} : { from: record.from }),
    });
    onBuilt();
  }

  /** One settle at a time: two status requests must not restart twice. */
  function settle(): Promise<void> {
    settling ??= settleUnwatched().finally(() => {
      settling = undefined;
    });
    return settling;
  }

  async function status(): Promise<UpdateStatus> {
    if (!availability.available) return { available: false, reason: availability.reason };
    await settle();
    const { repo, running } = availability;
    const latest = await readMain(repo).catch(() => undefined);
    if (latest === undefined) {
      return { available: false, reason: `No local ${UPDATE_REF} branch in ${repo}.` };
    }
    const behind = await commitsBehind(repo, running);
    return { available: true, running, latest, behind, ...record.job };
  }

  const busy = (): boolean =>
    starting || record.job.state === "building" || record.job.state === "restarting";

  /** Moves onto `target`, which `current` already is. */
  async function restartOnto(target: string): Promise<void> {
    if (!availability.available) return;
    log?.info({ target }, "update: restarting onto the finished build");
    await save({
      job: { state: "restarting", target, startedAt: new Date(now()).toISOString() },
      from: availability.running,
    });
    setTimeout(onBuilt, ANSWER_MS);
  }

  /** Starts `release.sh` on `main` and records how it ends. The caller holds `starting`. */
  async function build({
    target,
    background,
  }: {
    target: string;
    background: boolean;
  }): Promise<void> {
    if (!availability.available) return;
    const { repo, running } = availability;
    const startedAt = new Date(now()).toISOString();
    const { pid, exited } = await spawnRelease({
      script: join(repo, "scripts", "release.sh"),
      args: [UPDATE_REF],
      cwd: repo,
      env: {
        ...scrubbedEnv(env),
        PI_CANOPY_DATA_DIR: dataDir,
        ...(background ? { PI_CANOPY_RELEASE_RESTART: "no" } : {}),
      },
      log: files.log,
    });
    log?.info({ pid, target, background }, "update: release.sh started");
    watching = true;
    const job = { state: "building", target, startedAt } as const;
    // No `from` in the background: a server that moved onto an earlier build must keep waiting for
    // this one, not take the move as its end.
    await save(background ? { job, pid, background } : { job, pid, from: running });
    // Nothing awaits this chain, so a failed write (the data dir gone, a full disk) is logged
    // here instead of becoming an unhandled rejection, which would stop the server.
    void exited
      .then(async (code) => {
        watching = false;
        if (code !== 0) {
          log?.warn({ target, code }, "update: release.sh failed");
          await failed(target, startedAt);
        } else if (background) {
          log?.info({ target }, "update: built; the next page load switches to it");
          await save(IDLE);
        } else {
          log?.info({ target }, "update: release built, restarting");
          await save({ job: { state: "restarting", target, startedAt }, from: running });
          onBuilt();
        }
      })
      .catch((error: unknown) => {
        log?.warn({ err: error, target }, "update: could not record how release.sh ended");
      });
  }

  /** Whether `current` was built from `main`. A rollback (`just release <sha>`) was not: it stays. */
  async function followsMain(): Promise<boolean> {
    const text = await readFile(currentRelease, "utf8").catch(() => "");
    return /^ref=(.+)$/m.exec(text)?.[1] === UPDATE_REF;
  }

  return {
    async buildInBackground() {
      if (!availability.available) return;
      await settle();
      if (busy()) return;
      starting = true;
      try {
        const main = await readMain(availability.repo);
        if (now() - Date.parse(main.committedAt) < QUIET_MS) return;
        const { job } = record;
        if (job.state === "failed" && job.target === main.sha) return;
        const current = await readReleaseInfo(currentRelease);
        if (current === null || current.sha === main.sha || !(await followsMain())) return;
        await build({ target: main.sha, background: true });
      } finally {
        starting = false;
      }
    },
    async switchIfBuilt() {
      if (!availability.available) return false;
      if (record.job.state === "restarting") return true;
      const current = await readReleaseInfo(currentRelease);
      if (current === null || current.sha === availability.running) return false;
      // A build may be going on for a later commit. It runs on, and the next server adopts it, so
      // its record stays.
      if (record.job.state === "building" || starting) setTimeout(onBuilt, ANSWER_MS);
      else await restartOnto(current.sha);
      return true;
    },
    async init() {
      if (!availability.available) return;
      const saved = await readUpdateRecord(files.json);
      const job = saved.job;
      const tail = await logTail(files.log);
      const error =
        job.state === "restarting"
          ? "The server restarted on the old release."
          : tail || "release.sh stopped before it swapped releases.";
      const settled = settleRecord({
        record: saved,
        running: availability.running,
        isAlive,
        error,
      });
      if (settled !== saved) {
        log?.info({ from: job.state, to: settled.job.state }, "update state settled at startup");
        await save(settled);
      } else {
        record = saved;
      }
    },
    status,
    async start() {
      if (!availability.available) return { kind: "unavailable", reason: availability.reason };
      await settle();
      if (busy()) return { kind: "running" };
      starting = true;
      try {
        const target = (await readMain(availability.repo)).sha;
        const current = await readReleaseInfo(currentRelease);
        if (current?.sha === target && target !== availability.running) {
          await restartOnto(target);
        } else {
          await build({ target, background: false });
        }
        return { kind: "started", status: await status() };
      } finally {
        starting = false;
      }
    },
  };
}
