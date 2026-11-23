import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai";
import lockfile from "proper-lockfile";
import { z } from "zod";

/**
 * Stale age of the `auth.json` lock, the same value the pi CLI uses (pi-coding-agent 1.6.0
 * `dist/core/auth-storage.js:83,93-97`: `lockfile.lock(authPath, { retries: 0, stale: 30_000, onCompromised })`).
 * A lock directory older than this is taken over.
 */
export const AUTH_LOCK_STALE_MS = 30_000;

export type AuthFileErrorKind =
  | "unreadable"
  | "invalid_json"
  | "not_an_object"
  | "invalid_entry"
  | "lock_compromised";

/** Storage failure of the auth file. Messages name the path and provider, never a secret value. */
export class AuthFileError extends Error {
  override readonly name = "AuthFileError";
  readonly kind: AuthFileErrorKind;
  readonly path: string;
  readonly providerId: string | undefined;

  constructor({
    kind,
    path,
    providerId,
    message,
  }: {
    kind: AuthFileErrorKind;
    path: string;
    providerId?: string;
    message: string;
  }) {
    super(message);
    this.kind = kind;
    this.path = path;
    this.providerId = providerId;
  }
}

export type AuthFileCredentialStoreOptions = {
  /** Path of `auth.json`. */
  readonly path: string;
  /** Lock stale age; default {@link AUTH_LOCK_STALE_MS}. */
  readonly staleMs?: number;
  /** How long `modify`/`delete` wait for another holder before failing; default `staleMs`, as in the pi CLI. */
  readonly lockWaitMs?: number;
};

// Shapes of pi-ai 1.6.0 `Credential` (dist/auth/types.d.ts:15-32). Loose objects keep extra fields such as
// `accountId`, so a round trip never drops data another tool wrote.
const ApiKeyCredentialSchema = z.looseObject({
  type: z.literal("api_key"),
  key: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});
const OAuthCredentialSchema = z.looseObject({
  type: z.literal("oauth"),
  refresh: z.string(),
  access: z.string(),
  expires: z.number(),
});
const CredentialSchema = z.discriminatedUnion("type", [
  ApiKeyCredentialSchema,
  OAuthCredentialSchema,
]);
const AuthFileSchema = z.record(z.string(), z.unknown());

type AuthFileData = Record<string, unknown>;

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const MAX_RETRY_DELAY_MS = 1_000;

/**
 * A pi-ai `CredentialStore` (`dist/auth/types.d.ts:57-79`) over the pi CLI's `auth.json`.
 *
 * - `modify` and `delete` hold the same `proper-lockfile` lock the pi CLI takes, re-read the file inside it, and write
 *   it atomically (temp file, fsync, rename) at mode 0600.
 * - Only the named provider's entry changes; other providers and unknown top-level keys are kept as read.
 * - `read` and `list` take no lock: the rename makes every read see a whole file.
 */
export function createAuthFileCredentialStore(
  options: AuthFileCredentialStoreOptions,
): CredentialStore {
  const path = options.path;
  const staleMs = options.staleMs ?? AUTH_LOCK_STALE_MS;
  const lockWaitMs = options.lockWaitMs ?? staleMs;

  async function readData(): Promise<AuthFileData> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return {};
      throw new AuthFileError({
        kind: "unreadable",
        path,
        message: `Cannot read ${path} (${errorCode(error) ?? "unknown error"})`,
      });
    }
    return parseAuthFile({ path, text });
  }

  function entry({
    data,
    providerId,
  }: {
    data: AuthFileData;
    providerId: string;
  }): Credential | undefined {
    if (!Object.hasOwn(data, providerId)) return undefined;
    const parsed = CredentialSchema.safeParse(data[providerId]);
    if (!parsed.success) {
      throw new AuthFileError({
        kind: "invalid_entry",
        path,
        providerId,
        message: `Entry "${providerId}" in ${path} is not an api_key or oauth credential`,
      });
    }
    return parsed.data;
  }

  /** Run `fn` on the current file under the lock; write its `next` value when it returns one. */
  async function withLock<T>(
    fn: (data: AuthFileData) => Promise<{ result: T; next?: AuthFileData }>,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    signal?.throwIfAborted();
    const target = await ensureFile(path);
    let compromised: Error | undefined;
    const release = await acquireLock({
      target,
      staleMs,
      lockWaitMs,
      signal,
      onCompromised: (error) => {
        compromised = error;
      },
    });
    const throwIfCompromised = () => {
      if (compromised !== undefined) {
        throw new AuthFileError({
          kind: "lock_compromised",
          path,
          message: `Lock on ${path} was lost before the write (${compromised.message})`,
        });
      }
    };
    try {
      signal?.throwIfAborted();
      const { result, next } = await fn(await readData());
      throwIfCompromised();
      signal?.throwIfAborted();
      if (next !== undefined) await writeAtomic({ target, data: next });
      throwIfCompromised();
      return result;
    } finally {
      await release().catch(() => {
        // An unlock error after a compromise is expected; the write already succeeded or threw.
      });
    }
  }

  return {
    async read(providerId: string, opts?: AuthOperationOptions) {
      opts?.signal?.throwIfAborted();
      return entry({ data: await readData(), providerId });
    },

    async list(opts?: AuthOperationOptions) {
      opts?.signal?.throwIfAborted();
      const data = await readData();
      const infos: CredentialInfo[] = [];
      for (const [providerId, value] of Object.entries(data)) {
        const parsed = CredentialSchema.safeParse(value);
        if (parsed.success) infos.push({ providerId, type: parsed.data.type });
      }
      return infos;
    },

    async modify(
      providerId: string,
      fn: (current: Credential | undefined) => Promise<Credential | undefined>,
      opts?: AuthOperationOptions,
    ) {
      return withLock(async (data) => {
        const current = entry({ data, providerId });
        const next = await fn(current);
        if (next === undefined) return { result: current };
        return { result: next, next: { ...data, [providerId]: next } };
      }, opts?.signal);
    },

    async delete(providerId: string, opts?: AuthOperationOptions) {
      await withLock(async (data) => {
        if (!Object.hasOwn(data, providerId)) return { result: undefined };
        const { [providerId]: _removed, ...rest } = data;
        return { result: undefined, next: rest };
      }, opts?.signal);
    },
  };
}

function parseAuthFile({ path, text }: { path: string; text: string }): AuthFileData {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    // The SyntaxError message quotes file content, which may be a secret; it is not passed on.
    throw new AuthFileError({ kind: "invalid_json", path, message: `${path} is not valid JSON` });
  }
  const parsed = AuthFileSchema.safeParse(json);
  if (!parsed.success || Array.isArray(json)) {
    throw new AuthFileError({
      kind: "not_an_object",
      path,
      message: `${path} must hold a JSON object`,
    });
  }
  return parsed.data;
}

/** Create the parent directory (0700) and an empty `{}` file (0600) when missing; return the resolved real path. */
async function ensureFile(path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true, mode: DIR_MODE });
  try {
    await writeFile(path, "{}", { encoding: "utf8", mode: FILE_MODE, flag: "wx" });
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
  // Write through a symlink to its target, and lock the target, so symlinked aliases share one lock
  // (proper-lockfile resolves the real path itself by default; pi CLI relies on the same, auth-storage.js:92).
  return realpath(path);
}

async function acquireLock({
  target,
  staleMs,
  lockWaitMs,
  signal,
  onCompromised,
}: {
  target: string;
  staleMs: number;
  lockWaitMs: number;
  signal: AbortSignal | undefined;
  onCompromised: (error: Error) => void;
}): Promise<() => Promise<void>> {
  const deadline = Date.now() + lockWaitMs;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await lockfile.lock(target, { retries: 0, stale: staleMs, onCompromised });
    } catch (error) {
      const remainingMs = deadline - Date.now();
      if (errorCode(error) !== "ELOCKED" || remainingMs <= 0) throw error;
      const baseMs = Math.min(10 * 2 ** attempt, MAX_RETRY_DELAY_MS / 2);
      const delayMs = Math.min(Math.round(baseMs * (1 + Math.random())), remainingMs);
      await sleep(delayMs, undefined, signal === undefined ? undefined : { signal });
    }
  }
}

async function writeAtomic({ target, data }: { target: string; data: AuthFileData }) {
  const temp = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const handle = await open(temp, "wx", FILE_MODE);
    try {
      await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`, "utf8");
      // The open mode is reduced by the umask; set it exactly.
      await handle.chmod(FILE_MODE);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}
