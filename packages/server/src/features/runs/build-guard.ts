/**
 * The build guardrails (spec §11.2, FR-26) as pure-ish checks the build extension's
 * `ToolHooks.beforeTool` hook runs before a coding tool executes:
 *
 * - `bash`: `checkBuildCommand` with the root's base branch. A push is blocked; changing remotes or
 *   worktrees, deleting a branch, or moving the base branch asks the user first. A heavy test
 *   command (`vitest`, `pnpm test`, ...: `checks/heavy-command.ts`) is blocked with a pointer to
 *   `run_check`, which queues it with the other nodes' checks (tree workflow U3).
 * - `write` and `edit`: a target path outside the thread's worktree asks the user first. The path is read
 *   the way pi-durable's tools read it (`tools/path-utils.js`: a leading `@` dropped, Unicode spaces
 *   made plain; `env/node.js` `resolvePath`: `~` is the home directory, `file://` URLs are paths,
 *   others resolve against the cwd, which is the worktree). Symlinks are followed through the
 *   deepest part of the path that exists, so a link inside the worktree that points out of it is
 *   refused. The worktree's `.git` file is refused too: rewriting it would detach the worktree.
 */
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBuildCommand } from "@pi-canopy/shared/git/push-guard";
import { git } from "@/features/threads/repo";
import { findHeavyCommand, type HeavyCommandPattern } from "@/features/checks/heavy-command";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

export type GuardDecision =
  | { readonly kind: "allowed" }
  /** The call runs only after the user approves it (`approvals/approval-gate.ts`). */
  | { readonly kind: "ask"; readonly reason: string }
  | { readonly kind: "blocked"; readonly reason: string };

const ALLOWED: GuardDecision = { kind: "allowed" };

/** The absolute path a write or edit tool would touch, before symlinks. */
export function toolTargetPath(cwd: string, raw: string): string {
  let path = raw.replace(UNICODE_SPACES, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = homedir();
  else if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
  else if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      // As pi-durable does: a malformed URL stays an ordinary path.
    }
  }
  return resolve(cwd, path);
}

/** `path` with symlinks resolved through its deepest existing ancestor. */
async function realTarget(path: string): Promise<string> {
  const rest: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(await realpath(current), ...rest);
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      rest.unshift(basename(current));
      current = parent;
    }
  }
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/** §11.2: write and edit stay inside the worktree unless the user approves; never its `.git`. */
export async function checkWritePath(input: {
  readonly worktree: string;
  readonly path: string;
}): Promise<GuardDecision> {
  const target = toolTargetPath(input.worktree, input.path);
  const root = await realTarget(input.worktree);
  const real = await realTarget(target);
  if (!inside(root, real)) {
    return {
      kind: "ask",
      reason: `"${input.path}" is outside the worktree ${input.worktree}.`,
    };
  }
  const first = relative(root, real).split(sep)[0];
  if (first === ".git") {
    return { kind: "blocked", reason: "Build runs may not write the worktree's .git file." };
  }
  return ALLOWED;
}

/**
 * Tree-roles FR-S1: why `target` is protected (the config dir, the data dir, `auth.json`), or
 * undefined. The thread's own worktree is never protected, though it lives in the data dir.
 */
export async function protectedPathReason(input: {
  readonly target: string;
  readonly worktree: string;
  readonly protectedPaths: readonly string[];
}): Promise<string | undefined> {
  if (input.protectedPaths.length === 0) return undefined;
  const real = await realTarget(input.target);
  const worktree = await realTarget(input.worktree);
  if (real === worktree || inside(worktree, real)) return undefined;
  for (const path of input.protectedPaths) {
    for (const root of new Set([resolve(path), await realTarget(path)])) {
      if (real === root || inside(root, real)) {
        return `"${input.target}" is a protected path (pi-canopy's config, data or credentials) and is never touched.`;
      }
    }
  }
  return undefined;
}

/** Absolute and `~/` paths a bash command names: a best-effort scan (FR-S2). */
const COMMAND_PATHS = /(?:^|[\s'"=:(])((?:~|\/)[^\s'"`;|&<>()]*)/g;

async function protectedCommandReason(
  command: string,
  worktree: string,
  protectedPaths: readonly string[],
): Promise<string | undefined> {
  for (const match of command.matchAll(COMMAND_PATHS)) {
    const raw = match[1];
    if (raw === undefined || (raw.startsWith("~") && raw !== "~" && !raw.startsWith("~/"))) {
      continue;
    }
    const reason = await protectedPathReason({
      target: toolTargetPath(worktree, raw),
      worktree,
      protectedPaths,
    });
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/** What the hook knows about the calling thread. */
export type BuildGuardTarget = {
  readonly worktree: string;
  readonly baseBranch: string;
  /** The node's own branch; undefined while an agent resolve works in the integration worktree. */
  readonly nodeBranch?: string;
};

/**
 * The warning for a bash call that left the node's branch (a `git checkout <branch>` the text
 * check could not tell from a file restore), or undefined when HEAD is still on `nodeBranch`.
 */
export async function offBranchWarning(
  input: { readonly worktree: string; readonly nodeBranch: string },
  run: typeof git = git,
): Promise<string | undefined> {
  const head = await run(input.worktree, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const current = head.kind === "ok" ? head.stdout.trim() : "";
  if (current === input.nodeBranch) return undefined;
  const where = current === "" ? "a detached HEAD" : `branch ${current}`;
  return (
    `[canopy] This worktree is now on ${where}, not your branch ${input.nodeBranch}. ` +
    `Run "git switch ${input.nodeBranch}" before anything else: your work lands from that branch.`
  );
}

/**
 * The decision for one tool call of a build conversation. `target` is undefined when the thread has
 * no worktree on record: then every write, edit and bash call is blocked.
 */
export async function checkBuildToolCall(input: {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly target: BuildGuardTarget | undefined;
  /** Default `DEFAULT_HEAVY_COMMANDS`. */
  readonly heavyCommands?: readonly HeavyCommandPattern[];
  /** Tree-roles FR-S1: paths no tool touches outside the worktree. Default: none. */
  readonly protectedPaths?: readonly string[];
}): Promise<GuardDecision> {
  const { name, args, target } = input;
  const protectedPaths = input.protectedPaths ?? [];
  if (name === "read") {
    const path = typeof args.path === "string" ? args.path : "";
    if (target === undefined || path === "") return ALLOWED;
    const reason = await protectedPathReason({
      target: toolTargetPath(target.worktree, path),
      worktree: target.worktree,
      protectedPaths,
    });
    return reason === undefined ? ALLOWED : { kind: "blocked", reason };
  }
  if (name !== "bash" && name !== "write" && name !== "edit") return ALLOWED;
  if (target === undefined) {
    return { kind: "blocked", reason: "This thread has no build worktree." };
  }
  if (name === "bash") {
    const command = typeof args.command === "string" ? args.command : "";
    const secret = await protectedCommandReason(command, target.worktree, protectedPaths);
    if (secret !== undefined) return { kind: "blocked", reason: secret };
    const check = checkBuildCommand(command, {
      baseBranch: target.baseBranch,
      ...(target.nodeBranch === undefined ? {} : { nodeBranch: target.nodeBranch }),
    });
    if (check.kind === "rejected") return { kind: "blocked", reason: check.reason };
    const heavy = findHeavyCommand(command, input.heavyCommands);
    if (heavy !== undefined) {
      return {
        kind: "blocked",
        reason:
          `"${heavy}" is a heavy test command: run it with run_check({ command }) instead, ` +
          "so shared pi-check coordinates it with every other caller. One command per call, no cd.",
      };
    }
    return check;
  }
  const path = typeof args.path === "string" ? args.path : "";
  const secret = await protectedPathReason({
    target: toolTargetPath(target.worktree, path),
    worktree: target.worktree,
    protectedPaths,
  });
  if (secret !== undefined) return { kind: "blocked", reason: secret };
  return checkWritePath({ worktree: target.worktree, path });
}
