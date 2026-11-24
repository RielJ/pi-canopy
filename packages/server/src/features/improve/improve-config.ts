/**
 * W13.1-2: the Improve repo path. `improve.repoPath` in `config.json` wins; without it the server
 * uses the git top level of its own source directory, if that directory is in a git checkout;
 * else there is none. `saveImproveRepoPath` rewrites `config.json` atomically (write-file-atomic:
 * temp file, fsync, rename) and keeps every other key.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

/** The part of `config.json` this feature reads. Other keys belong to other features. */
const ImproveFileSchema = z.looseObject({
  improve: z.looseObject({ repoPath: z.string().min(1).optional() }).optional(),
});

/** Any JSON object: `config.json` as a whole, kept as is apart from `improve.repoPath`. */
const ConfigObjectSchema = z.record(z.string(), z.unknown());

export class ImproveConfigError extends Error {}

/** `config.json` parsed, `{}` when missing. Throws `ImproveConfigError` for bad JSON. */
async function readConfig(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImproveConfigError(`${path} is not valid JSON`);
  }
  const parsed = ConfigObjectSchema.safeParse(json);
  if (!parsed.success) throw new ImproveConfigError(`${path} is not a JSON object`);
  return parsed.data;
}

/** `improve.repoPath` from `config.json`, or undefined when unset. */
export async function configuredRepoPath(configJson: string): Promise<string | undefined> {
  const parsed = ImproveFileSchema.safeParse(await readConfig(configJson));
  if (!parsed.success) throw new ImproveConfigError(`${configJson}: improve.repoPath is invalid`);
  return parsed.data.improve?.repoPath;
}

/** `git rev-parse --show-toplevel` in `dir`, or undefined outside a checkout. */
export async function gitTopLevel(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd: dir,
      env: GIT_ENV,
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
    });
    const top = stdout.trim();
    return top === "" ? undefined : top;
  } catch {
    return undefined;
  }
}

/** W13.1: config first, then the source checkout, else null. */
export async function resolveImproveRepoPath({
  configJson,
  sourceDir,
}: {
  configJson: string;
  sourceDir: string;
}): Promise<string | null> {
  return (await configuredRepoPath(configJson)) ?? (await gitTopLevel(sourceDir)) ?? null;
}

/** W13.2: set `improve.repoPath`, keeping every other key of `config.json`. */
export async function saveImproveRepoPath({
  configJson,
  repoPath,
}: {
  configJson: string;
  repoPath: string;
}): Promise<void> {
  const config = await readConfig(configJson);
  const previous = ConfigObjectSchema.safeParse(config["improve"]);
  const improve = { ...(previous.success ? previous.data : {}), repoPath };
  await mkdir(dirname(configJson), { recursive: true });
  await writeFileAtomic(configJson, `${JSON.stringify({ ...config, improve }, null, 2)}\n`);
}
