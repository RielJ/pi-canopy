/**
 * The repository's own check commands for a discuss thread's `run` (spec §12.2): the root
 * `package.json` scripts and `justfile` recipes whose names say they check the code (test,
 * typecheck, lint, check, ci, build, `*:check`), read at the thread's commit.
 *
 * Names that start servers, watch, install, publish or release stay out, so `run` cannot start a
 * long-lived process or ship anything. Checks run in the disposable scratch worktree, so a check
 * that writes files (a build's `dist/`) touches nothing the user keeps.
 *
 * Package scripts may take extra arguments (one test file, `-t name`): npm, pnpm, yarn and bun quote
 * them when they append them to the script's shell line. just recipes may not: `just test release`
 * runs the `release` recipe too.
 *
 * The justfile is read with a line pattern, not `just --summary`: the scratch worktree may not exist
 * yet, and recipe headers are one line (`name params*: deps`). No npm justfile parser is maintained.
 */
import type { Context } from "@earendil-works/chord/context";
import { z } from "zod";
import type { ConfiguredCommand, RunAllowlist } from "./argv-policy";
import { type GitTree, listTree, readBlob } from "./git-tree";

/** A name that checks the code: `test`, `typecheck`, `lint:css`, `fmt:check`, `check-types`. */
const CHECK_NAME =
  /^(test|tests|typecheck|type-check|types|tsc|lint|check|checks|ci|verify|validate|build)([:-][\w:.-]+)?$|[:-]check$/;
/** Parts of a name that start a long-lived process, change the machine, or ship something. */
const UNSAFE_PART =
  /(^|[:-])(dev|start|serve|watch|install|publish|release|deploy|preview)([:-]|$)/;

const MAX_FILE_BYTES = 256 * 1024;

const PackageJson = z.object({ scripts: z.record(z.string(), z.unknown()) });

type PackageManager = "pnpm" | "yarn" | "bun" | "npm";

function isCheckName(name: string): boolean {
  return CHECK_NAME.test(name) && !UNSAFE_PART.test(name);
}

function packageManager(lockfiles: readonly string[]): PackageManager {
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb")) return "bun";
  return "npm";
}

/** The argv forms that run script `name`: `pnpm test` and `pnpm run test`, `npm run test`, … */
function scriptArgvs(pm: PackageManager, name: string): (readonly [string, ...string[]])[] {
  switch (pm) {
    case "pnpm":
    case "yarn":
      return [
        [pm, name],
        [pm, "run", name],
      ];
    case "bun":
      // `bun test` is bun's own test runner, not the `test` script.
      return [["bun", "run", name]];
    case "npm":
      return name === "test"
        ? [
            ["npm", "test"],
            ["npm", "run", name],
          ]
        : [["npm", "run", name]];
  }
}

function packageScripts(packageJson: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(packageJson);
  } catch {
    return [];
  }
  const parsed = PackageJson.safeParse(raw);
  if (!parsed.success) return [];
  return Object.entries(parsed.data.scripts)
    .filter(([, body]) => typeof body === "string")
    .map(([name]) => name);
}

/** Public recipe names: unindented `name params*:` headers, not `name :=` assignments or `_name`. */
function justRecipes(justfile: string): string[] {
  const names: string[] = [];
  for (const line of justfile.split("\n")) {
    const match = /^@?([A-Za-z][\w-]*)(?:\s+[^:=]*)?:(?!=)/.exec(line);
    if (match?.[1] !== undefined && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

/** The allowlist for these root files. Missing or malformed files add nothing. */
export function scriptAllowlist(input: {
  readonly packageJson?: string;
  readonly justfile?: string;
  readonly lockfiles: readonly string[];
}): RunAllowlist {
  const commands: ConfiguredCommand[] = [];
  if (input.packageJson !== undefined) {
    const pm = packageManager(input.lockfiles);
    for (const name of packageScripts(input.packageJson).filter(isCheckName)) {
      for (const argv of scriptArgvs(pm, name)) commands.push({ name, argv, extraArgs: "append" });
    }
  }
  if (input.justfile !== undefined) {
    for (const name of justRecipes(input.justfile).filter(isCheckName)) {
      commands.push({ name, argv: ["just", name], extraArgs: "none" });
    }
  }
  return { commands };
}

/** Lockfiles that pick the package manager. */
export const LOCKFILE_NAMES = [
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
];
const JUSTFILE_NAMES = ["justfile", "Justfile", ".justfile"];

/** The allowlist from the root files at `tree.commit`. A git failure gives no commands. */
export async function readRepoScripts(tree: GitTree, context: Context): Promise<RunAllowlist> {
  const root = await listTree(tree, "", context);
  if (!root.ok) return { commands: [] };
  const files = new Map(
    root.value.filter((entry) => entry.kind === "file").map((entry) => [entry.name, entry.oid]),
  );
  const text = async (name: string | undefined): Promise<string | undefined> => {
    const oid = name === undefined ? undefined : files.get(name);
    if (oid === undefined) return undefined;
    const blob = await readBlob(tree, oid, MAX_FILE_BYTES, context);
    return blob.ok && !blob.value.truncated ? blob.value.bytes.toString("utf8") : undefined;
  };
  return scriptAllowlist({
    packageJson: await text("package.json"),
    justfile: await text(JUSTFILE_NAMES.find((name) => files.has(name))),
    lockfiles: LOCKFILE_NAMES.filter((name) => files.has(name)),
  });
}
