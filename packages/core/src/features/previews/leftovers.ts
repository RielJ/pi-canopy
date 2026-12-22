/**
 * `<dataDir>/previews.json`: the ports and process groups of the previews that run now. Each is
 * written down before or right as it starts and taken out once it is gone, so what a killed server
 * leaves in the file is what the next one has to stop and turn off.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { uptime } from "node:os";
import { promisify } from "node:util";
import type { Logger } from "pino";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { groupAlive, stopGroup } from "./preview-process";
import { inRange, type PortRange, type TailscaleServe } from "./tailscale-serve";

const run = promisify(execFile);

const LeftoverSchema = z.object({
  port: z.int(),
  published: z.boolean(),
  /** The process group of the preview's command, while it has one. */
  group: z.object({ pid: z.int().min(2), spawnedAt: z.number() }).nullable(),
});
export type Leftover = z.infer<typeof LeftoverSchema>;

const FileSchema = z.object({ previews: z.array(LeftoverSchema) });

export interface PreviewLedger {
  /** Merges `patch` into the port's entry, written to disk when this returns. */
  set(port: number, patch: Partial<Omit<Leftover, "port">>): void;
  remove(port: number): void;
}

export function createPreviewLedger(path: string): PreviewLedger & {
  /** What the last server left. Call before the first `set`. */
  load(): Promise<readonly Leftover[]>;
} {
  const entries = new Map<number, Leftover>();
  // Synchronous: an entry must be on disk before the process or port it names exists.
  const save = (): void =>
    writeFileAtomic.sync(path, `${JSON.stringify({ previews: [...entries.values()] })}\n`, {
      mode: 0o600,
    });
  return {
    async load() {
      const text = await readFile(path, "utf8").catch((error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
        throw error;
      });
      if (text === null) return [];
      const { previews } = FileSchema.parse(JSON.parse(text));
      for (const each of previews) entries.set(each.port, each);
      return previews;
    },
    set(port, patch) {
      const before = entries.get(port) ?? { port, published: false, group: null };
      entries.set(port, { ...before, ...patch });
      save();
    },
    remove(port) {
      if (entries.delete(port)) save();
    },
  };
}

/** `ps` prints whole seconds, and the clock can be set while the machine runs. */
const START_TOLERANCE_MS = 10_000;

/**
 * True when the group is still the one the last server started. A pid is used again after a while,
 * so the leader's start time must match. A leader that is gone keeps its pid taken for as long as
 * its group lives.
 */
async function isOurs({ pid, spawnedAt }: NonNullable<Leftover["group"]>): Promise<boolean> {
  if (Date.now() - uptime() * 1000 > spawnedAt || !groupAlive(pid)) return false;
  const env = { PATH: process.env["PATH"] ?? "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" };
  // `ps` exits 1 for a pid that is gone.
  const started = await run("ps", ["-o", "lstart=", "-p", String(pid)], { env }).then(
    ({ stdout }) => stdout.trim(),
    () => "",
  );
  if (started === "") return groupAlive(pid);
  return Math.abs(Date.parse(`${started} UTC`) - spawnedAt) <= START_TOLERANCE_MS;
}

/**
 * Stops what the last server left running and turns its published ports off. An entry whose port
 * could not be turned off stays in the file for the next boot; one outside the range is dropped
 * without touching the port.
 */
export async function clearLeftovers({
  leftovers,
  ledger,
  ports,
  serve,
  log,
}: {
  leftovers: readonly Leftover[];
  ledger: PreviewLedger;
  ports: PortRange;
  serve: TailscaleServe;
  log: Pick<Logger, "info" | "warn">;
}): Promise<void> {
  for (const { port, published, group } of leftovers) {
    if (group !== null && (await isOurs(group))) {
      await stopGroup(group.pid);
      log.info({ port, pid: group.pid }, "stopped a preview the last server left running");
    }
    if (published && inRange(port, ports)) {
      try {
        await serve.unpublish(port);
        log.info({ port }, "turned off a preview port the last server left on");
      } catch (error) {
        ledger.set(port, { group: null });
        log.warn({ err: error, port }, "a leftover preview port could not be turned off");
        continue;
      }
    } else if (published) {
      log.warn({ port }, "a leftover preview port is outside previewPorts; left as it is");
    }
    ledger.remove(port);
  }
}
