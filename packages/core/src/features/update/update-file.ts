/**
 * `<dataDir>/update.json`: the last update, kept on disk so its state survives the restart it ends
 * in. `<dataDir>/update.log`: the output of the last `release.sh` run.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { UpdateJobSchema, type UpdateJob } from "@pi-canopy/shared/devices/server-update";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";

/** How many log lines a failed update shows. */
export const LOG_TAIL_LINES = 20;

/** The job plus what startup needs to settle a `building` entry left by an earlier server. */
export const UpdateRecordSchema = z.object({
  job: UpdateJobSchema,
  /** The `release.sh` pid, while it builds. */
  pid: z.int().optional(),
  /** The sha the server ran when the update started. */
  from: z.string().optional(),
  /** The server started this build itself: it swaps `current` and restarts nothing. */
  background: z.boolean().optional(),
});
export type UpdateRecord = z.infer<typeof UpdateRecordSchema>;

export const IDLE: UpdateRecord = { job: { state: "idle" } };

export function updateFiles(dataDir: string): { json: string; log: string } {
  return { json: join(dataDir, "update.json"), log: join(dataDir, "update.log") };
}

/** The saved record, or idle when the file is missing or unreadable. */
export async function readUpdateRecord(file: string): Promise<UpdateRecord> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return IDLE;
  }
  try {
    const parsed = UpdateRecordSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : IDLE;
  } catch {
    return IDLE;
  }
}

export async function writeUpdateRecord(file: string, record: UpdateRecord): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(record)}\n`);
}

/** The last {@link LOG_TAIL_LINES} non-empty lines of the log, or "" without one. */
export async function logTail(file: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return "";
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-LOG_TAIL_LINES)
    .join("\n");
}

/**
 * Settles a record this server did not start (an earlier server's, or one whose child it lost):
 * - `building` or `restarting` and `running` is the target, or `running` moved off `from`: the
 *   swap happened and this server runs it, so `idle`.
 * - `building` with its child alive: still `building`.
 * - otherwise (`building` with the child gone and no swap, or `restarting` that came back on the
 *   old release): `failed` with `error`.
 */
export function settleRecord({
  record,
  running,
  isAlive,
  error,
}: {
  record: UpdateRecord;
  running: string;
  isAlive: (pid: number) => boolean;
  error: string;
}): UpdateRecord {
  const job: UpdateJob = record.job;
  switch (job.state) {
    case "idle":
    case "failed":
      return record;
    case "building":
    case "restarting": {
      const swapped =
        running === job.target || (record.from !== undefined && running !== record.from);
      if (swapped) return IDLE;
      if (job.state === "building" && record.pid !== undefined && isAlive(record.pid)) {
        return record;
      }
      return {
        job: { state: "failed", target: job.target, startedAt: job.startedAt, error },
      };
    }
    default: {
      const exhaustive: never = job;
      return exhaustive;
    }
  }
}

/** `process.kill(pid, 0)`: whether a process with that pid exists. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}
