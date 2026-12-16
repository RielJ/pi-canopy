/**
 * Checks a node's tool call against its {@link NodePolicy} before pi runs it (option1-rewrite.md,
 * "`canopy-node`"; EXT-4). It reads arguments, not tool names, so a tool from the user's config
 * (`edit_many`, `service`, `read_ranges`) is checked the same way as pi's own `write`:
 *
 * - Every string under a path-like key (`path`, `files[].path`, `cwd`, ...) at any depth is a path.
 *   Paths resolve the way pi's tools read them: a leading `@` dropped, `~` is the home folder,
 *   `file://` URLs are paths, the rest resolve against the session's cwd. Symlinks are followed
 *   through the deepest part that exists, so a link inside the worktree that points out is caught.
 * - A tool in `readTools` may read inside `root` and the `readable` folders; elsewhere it asks.
 * - Any other tool with a path writes: refused when `writes` is false, refused for the worktree's
 *   `.git`, and asks outside `root`.
 * - Every string under a command-like key (`command`, `cmd`, `script`) runs through
 *   `policy.commands`; the first matching rule blocks or asks. With `policy.git`, each command
 *   also runs through the git guard: a push or leaving the node's branch blocks, remote and
 *   worktree changes ask.
 */
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBuildCommand } from "@pi-canopy/shared/git/push-guard";
import type { NodePolicy } from "@/features/protocol/messages";

export type GuardDecision =
  | { readonly kind: "allowed" }
  /** Runs only if the user approves (a card in the web). */
  | { readonly kind: "ask"; readonly reason: string }
  | { readonly kind: "blocked"; readonly reason: string };

const ALLOWED: GuardDecision = { kind: "allowed" };

const PATH_KEYS = new Set([
  "path",
  "paths",
  "file",
  "files",
  "filePath",
  "file_path",
  "filename",
  "cwd",
  "dir",
  "directory",
  "target",
  "destination",
]);
const COMMAND_KEYS = new Set(["command", "cmd", "script"]);
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** The path and command strings in a tool's arguments, at any depth. */
export function toolArguments(input: unknown): { paths: string[]; commands: string[] } {
  const paths: string[] = [];
  const commands: string[] = [];
  const visit = (value: unknown, key: string | undefined): void => {
    if (typeof value === "string") {
      if (key !== undefined && PATH_KEYS.has(key) && value.trim() !== "") paths.push(value);
      if (key !== undefined && COMMAND_KEYS.has(key)) commands.push(value);
    } else if (Array.isArray(value)) {
      // An array keeps its parent's key: `paths: ["a", "b"]` holds two paths.
      for (const item of value) visit(item, key);
    } else if (typeof value === "object" && value !== null) {
      for (const [name, child] of Object.entries(value)) visit(child, name);
    }
  };
  visit(input, undefined);
  return { paths, commands };
}

/** The absolute path a tool would touch, before symlinks. */
export function toolTargetPath(cwd: string, raw: string): string {
  let path = raw.replace(UNICODE_SPACES, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = homedir();
  else if (path.startsWith("~/")) path = join(homedir(), path.slice(2));
  else if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      // As pi does: a malformed URL stays an ordinary path.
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

function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function realFolder(path: string): Promise<string> {
  return realTarget(resolve(path));
}

export async function checkToolCall(args: {
  policy: NodePolicy;
  cwd: string;
  toolName: string;
  input: unknown;
}): Promise<GuardDecision> {
  const { policy, cwd, toolName } = args;
  if (policy.hiddenTools.includes(toolName)) {
    return { kind: "blocked", reason: `${toolName} is not available to this node` };
  }
  const { paths, commands } = toolArguments(args.input);

  let asked: GuardDecision = ALLOWED;
  for (const command of commands) {
    const rule = policy.commands.find((candidate) => new RegExp(candidate.pattern).test(command));
    if (rule) return { kind: rule.action === "block" ? "blocked" : "ask", reason: rule.reason };
    if (policy.git === undefined) continue;
    const git = checkBuildCommand(command, policy.git);
    if (git.kind === "rejected") return { kind: "blocked", reason: git.reason };
    if (git.kind === "ask" && asked.kind === "allowed") asked = git;
  }
  if (paths.length === 0) return asked;

  const root = await realFolder(policy.root);
  const reads = policy.readTools.includes(toolName);
  const readable = reads ? await Promise.all(policy.readable.map(realFolder)) : [];
  let decision: GuardDecision = asked;
  for (const raw of paths) {
    const target = await realTarget(toolTargetPath(cwd, raw));
    const next = reads ? checkRead(root, readable, target) : checkWrite(policy, root, target);
    if (next.kind === "blocked") return next;
    if (next.kind === "ask" && decision.kind === "allowed") decision = next;
  }
  return decision;
}

function checkRead(root: string, readable: readonly string[], target: string): GuardDecision {
  if (inside(root, target) || readable.some((folder) => inside(folder, target))) return ALLOWED;
  return { kind: "ask", reason: `reads ${target}, outside the node's worktree` };
}

function checkWrite(policy: NodePolicy, root: string, target: string): GuardDecision {
  if (!policy.writes) {
    return { kind: "blocked", reason: `this node only reads; ${target} would be written` };
  }
  if (inside(join(root, ".git"), target)) {
    return {
      kind: "blocked",
      reason: `${target} is the worktree's git link; changing it detaches the worktree`,
    };
  }
  if (!inside(root, target)) {
    return { kind: "ask", reason: `writes ${target}, outside the node's worktree` };
  }
  return ALLOWED;
}
