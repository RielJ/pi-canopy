/**
 * The models a pi host lists, kept between calls: a host needs a second or more to start and to
 * load the user's extensions, and the model picker must not wait that long each time.
 *
 * When it reads again:
 * - What decides the list changed ({@link HostModelListOptions.inputs}: a switch, a login, an
 *   installed package or extension): the next call reads it again and waits for the answer.
 * - The list is older than `refreshMs`: the next call returns it and reads again behind it. That
 *   finds what `inputs` cannot see, such as an extension edited in place.
 *
 * No call waits longer than `waitMs`. A read that takes longer goes on, and a later call gets it.
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ModelOption } from "@pi-canopy/shared/settings/models";
import type { Logger } from "pino";
import { authJsonPath } from "./pi-models";

const WAIT_MS = 5_000;
const REFRESH_MS = 30_000;
/** A host that has not answered by then never will; the next call asks again. */
const GIVE_UP_MS = 30_000;

export interface HostModelListOptions {
  /** Asks a host. Rejects when none can answer. */
  readonly read: () => Promise<readonly ModelOption[]>;
  /** Changes whenever the list may have. */
  readonly inputs: () => Promise<string>;
  readonly log: Pick<Logger, "warn">;
  /** Tests shorten these. */
  readonly waitMs?: number;
  readonly refreshMs?: number;
}

export interface KeptModels {
  readonly models: readonly ModelOption[];
  /** False when the inputs changed since and the host has not answered for the new ones. */
  readonly isCurrent: boolean;
}

export class HostModelList {
  private kept: { inputs: string; models: readonly ModelOption[]; readAt: number } | undefined;
  private reading: { inputs: string; done: Promise<void> } | undefined;

  constructor(private readonly options: HostModelListOptions) {}

  /** The last good list, or undefined when no host ever answered. */
  async get(): Promise<KeptModels | undefined> {
    const inputs = await this.options.inputs();
    const { kept } = this;
    if (kept?.inputs === inputs) {
      const refreshMs = this.options.refreshMs ?? REFRESH_MS;
      if (Date.now() - kept.readAt >= refreshMs) void this.refresh(inputs);
      return { models: kept.models, isCurrent: true };
    }
    await within(this.refresh(inputs), this.options.waitMs ?? WAIT_MS);
    return this.kept && { models: this.kept.models, isCurrent: this.kept.inputs === inputs };
  }

  /** Reads once for all callers with the same inputs. Never rejects. */
  private refresh(inputs: string): Promise<void> {
    if (this.reading?.inputs === inputs) return this.reading.done;
    const reading = { inputs, done: Promise.resolve() };
    reading.done = this.readInto(inputs, () => this.reading === reading).finally(() => {
      if (this.reading === reading) this.reading = undefined;
    });
    this.reading = reading;
    return reading.done;
  }

  /** Keeps the answer unless a read for newer inputs began meanwhile. */
  private async readInto(inputs: string, isLatest: () => boolean): Promise<void> {
    try {
      const models = await within(this.options.read(), GIVE_UP_MS);
      if (models === undefined) throw new Error(`no answer in ${GIVE_UP_MS / 1000} s`);
      if (isLatest()) this.kept = { inputs, models, readAt: Date.now() };
    } catch (error) {
      this.options.log.warn({ err: error }, "no pi host listed its models");
    }
  }
}

/** The promise's value, or undefined after `ms`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  const timer = new AbortController();
  try {
    return await Promise.race([
      promise,
      sleep(ms, undefined, { signal: timer.signal, ref: false }),
    ]);
  } finally {
    timer.abort();
  }
}

/** Changes with a login, `models.json`, pi's settings (its packages) and the extensions folder. */
export async function agentDirStamp(agentDir: string): Promise<string> {
  const extensions = join(agentDir, "extensions");
  const names = await readdir(extensions).catch(() => []);
  const paths = [
    authJsonPath(agentDir),
    join(agentDir, "models.json"),
    join(agentDir, "settings.json"),
    ...names.toSorted().map((name) => join(extensions, name)),
  ];
  const stamps = await Promise.all(
    paths.map((path) =>
      stat(path).then(
        ({ mtimeMs, size }) => `${path}:${mtimeMs}:${size}`,
        () => `${path}:none`,
      ),
    ),
  );
  return stamps.join("\n");
}
