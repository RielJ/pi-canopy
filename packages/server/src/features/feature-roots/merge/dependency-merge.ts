/**
 * Tree workflow U4b (plan section 5, "Lockfile conflicts"): when two nodes add dependencies, both
 * `package.json` and `pnpm-lock.yaml` conflict at merge. The server settles that with no model
 * call: it merges the `dependencies` and `devDependencies` maps from both sides, takes the other
 * side's lockfile and regenerates it with `pnpm install --lockfile-only`.
 *
 * The node's agent sees the conflict only when the same package gets two different versions, a
 * field other than those maps changed on both sides, a file outside `package.json` and
 * `pnpm-lock.yaml` conflicts, or the lockfile install fails.
 */
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { type Git, must } from "./feature-git";

const execFileAsync = promisify(execFile);

/** The maps merged entry by entry; any other field must change on one side only. */
const DEPENDENCY_MAPS = ["dependencies", "devDependencies"] as const;

const MANIFEST = "package.json";
const LOCKFILE = "pnpm-lock.yaml";

type JsonObject = { [key: string]: unknown };
/** A three-way pick: the value to keep, or a clash with what clashed. */
type Pick =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason?: string };

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Three-way pick for one value. `undefined` stands for "absent". Clash: both sides changed it. */
function pick(base: unknown, ours: unknown, theirs: unknown): Pick {
  if (same(ours, theirs)) return { ok: true, value: ours };
  if (same(ours, base)) return { ok: true, value: theirs };
  if (same(theirs, base)) return { ok: true, value: ours };
  return { ok: false };
}

/** Ours' key order, then the keys only theirs has, in theirs' order. */
function keysOf(...objects: readonly (JsonObject | undefined)[]): string[] {
  const keys = new Set<string>();
  for (const object of objects) for (const key of Object.keys(object ?? {})) keys.add(key);
  return [...keys];
}

function isSorted(keys: readonly string[]): boolean {
  return keys.every((key, index) => index === 0 || (keys[index - 1] ?? "") <= key);
}

function mergeMap(field: string, base: unknown, ours: unknown, theirs: unknown): Pick {
  const maps = [base, ours, theirs].map((value) => (value === undefined ? {} : value));
  const [b, o, t] = maps;
  if (!isObject(b) || !isObject(o) || !isObject(t)) {
    const whole = pick(base, ours, theirs);
    return whole.ok ? whole : { ok: false, reason: `\`${field}\` is not a map on both sides` };
  }
  const merged: JsonObject = {};
  const clashes: string[] = [];
  for (const name of keysOf(o, t)) {
    const one = pick(b[name], o[name], t[name]);
    if (!one.ok) clashes.push(`${name} (${String(o[name])} here, ${String(t[name])} there)`);
    else if (one.value !== undefined) merged[name] = one.value;
  }
  if (clashes.length > 0) {
    return { ok: false, reason: `version clash in \`${field}\`: ${clashes.join(", ")}` };
  }
  const keys = Object.keys(merged);
  if (keys.length === 0 && ours === undefined && theirs === undefined) {
    return { ok: true, value: undefined };
  }
  // pnpm keeps these maps sorted; keep them that way when ours was.
  if (!isSorted(Object.keys(o))) return { ok: true, value: merged };
  return {
    ok: true,
    value: Object.fromEntries(
      keys.toSorted((a, b) => (a < b ? -1 : 1)).map((key) => [key, merged[key]]),
    ),
  };
}

export type ManifestMerge =
  | { readonly kind: "merged"; readonly text: string }
  | { readonly kind: "clash"; readonly reason: string };

/**
 * Three-way merge of a `package.json`: the dependency maps entry by entry, every other top-level
 * field as a whole. `base` is undefined when both sides added the file. Keeps ours' indentation,
 * key order and trailing newline.
 */
export function mergePackageJson(input: {
  readonly base: string | undefined;
  readonly ours: string;
  readonly theirs: string;
}): ManifestMerge {
  let base: unknown;
  let ours: unknown;
  let theirs: unknown;
  try {
    base = input.base === undefined ? {} : JSON.parse(input.base);
    ours = JSON.parse(input.ours);
    theirs = JSON.parse(input.theirs);
  } catch {
    return { kind: "clash", reason: "package.json is not valid JSON on one side" };
  }
  if (!isObject(base) || !isObject(ours) || !isObject(theirs)) {
    return { kind: "clash", reason: "package.json is not a JSON object on one side" };
  }
  const merged: JsonObject = {};
  for (const field of keysOf(ours, theirs)) {
    const isMap = (DEPENDENCY_MAPS as readonly string[]).includes(field);
    const one = isMap
      ? mergeMap(field, base[field], ours[field], theirs[field])
      : pick(base[field], ours[field], theirs[field]);
    if (!one.ok) {
      return {
        kind: "clash",
        reason: one.reason ?? `\`${field}\` changed on both sides`,
      };
    }
    if (one.value !== undefined) merged[field] = one.value;
  }
  const indent = /^([ \t]+)"/m.exec(input.ours)?.[1] ?? "  ";
  const newline = input.ours.endsWith("\n") ? "\n" : "";
  return { kind: "merged", text: JSON.stringify(merged, null, indent) + newline };
}

/** Regenerates the lockfile in `cwd` from its `package.json` files. */
export type LockfileInstall = (input: {
  readonly cwd: string;
}) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;

const INSTALL_TIMEOUT_MS = 5 * 60_000;

/** `pnpm install --lockfile-only`: resolves versions and writes the lockfile, installs nothing. */
export const pnpmLockfileInstall: LockfileInstall = async ({ cwd }) => {
  try {
    await execFileAsync("pnpm", ["install", "--lockfile-only", "--prefer-offline"], {
      cwd,
      timeout: INSTALL_TIMEOUT_MS,
      env: { ...process.env, CI: "1" },
    });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message: message.split("\n").slice(0, 4).join("\n") };
  }
};

export type DependencyResolution =
  /** Every conflicted file is resolved and staged; the merge is ready to commit. */
  | { readonly kind: "resolved" }
  /** Left for the node: the conflict is as git left it. `reason` says why the server stopped. */
  | { readonly kind: "unresolved"; readonly reason?: string };

/** Only manifests and pnpm lockfiles conflict. */
export function isDependencyConflict(files: readonly string[]): boolean {
  return (
    files.some((file) => basename(file) === MANIFEST) &&
    files.every((file) => basename(file) === MANIFEST || basename(file) === LOCKFILE)
  );
}

/** The blob at one merge stage (1 base, 2 ours, 3 theirs), or undefined when that side has none. */
async function stage(
  git: Git,
  worktree: string,
  index: 1 | 2 | 3,
  file: string,
): Promise<string | undefined> {
  const shown = await git(worktree, ["show", `:${index}:${file}`]);
  return shown.kind === "ok" ? shown.stdout : undefined;
}

/**
 * Settles a mid-merge conflict limited to `package.json` and `pnpm-lock.yaml` files in `worktree`.
 * On success every conflicted file is staged; the caller commits the merge. Anything else leaves
 * the worktree exactly as git left it.
 */
export async function resolveDependencyConflict(input: {
  readonly git: Git;
  readonly worktree: string;
  readonly files: readonly string[];
  readonly install?: LockfileInstall;
}): Promise<DependencyResolution> {
  const { git, worktree, files } = input;
  if (!isDependencyConflict(files)) return { kind: "unresolved" };
  const manifests = files.filter((file) => basename(file) === MANIFEST);
  const lockfiles = files.filter((file) => basename(file) === LOCKFILE);
  // Merge every manifest in memory first, so a clash in one touches none of them.
  const merged: { readonly file: string; readonly text: string }[] = [];
  for (const file of manifests) {
    const [base, ours, theirs] = await Promise.all(
      ([1, 2, 3] as const).map((index) => stage(git, worktree, index, file)),
    );
    if (ours === undefined || theirs === undefined) {
      return { kind: "unresolved", reason: `${file} was deleted on one side` };
    }
    const result = mergePackageJson({ base, ours, theirs });
    if (result.kind === "clash") return { kind: "unresolved", reason: `${file}: ${result.reason}` };
    merged.push({ file, text: result.text });
  }
  for (const { file, text } of merged) await writeFile(join(worktree, file), text);
  await must(git, worktree, ["add", "--", ...manifests]);
  const install = input.install ?? pnpmLockfileInstall;
  for (const lockfile of lockfiles) {
    await must(git, worktree, ["checkout", "--theirs", "--", lockfile]);
    const installed = await install({ cwd: dirname(join(worktree, lockfile)) });
    if (!installed.ok) {
      // Put the lockfile conflict back, so the node sees it as git left it.
      await must(git, worktree, ["checkout", "-m", "--", lockfile]);
      return {
        kind: "unresolved",
        reason: `pnpm install --lockfile-only failed: ${installed.message}`,
      };
    }
    await must(git, worktree, ["add", "--", lockfile]);
  }
  return { kind: "resolved" };
}
