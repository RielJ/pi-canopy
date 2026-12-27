/**
 * Checks a node's tool call against its {@link NodePolicy} before pi runs it (option1-rewrite.md,
 * "`canopy-node`"; EXT-4). It reads arguments, not tool names, so a tool from the user's config
 * (`edit_many`, `service`, `read_ranges`) is checked the same way as pi's own `write`:
 *
 * - Every string under a path-like key (`path`, `files[].path`, `cwd`, ...) at any depth is a path.
 *   Paths resolve the way pi's tools read them: a leading `@` dropped, `~` is the home folder,
 *   `file://` URLs are paths, the rest resolve against the session's cwd. Symlinks are followed
 *   through the deepest part that exists, so a link inside the worktree that points out is caught.
 * - A path in `policy.protected` is refused for every tool, before any other rule, also inside
 *   `root` (a project at `~`) unless `root` itself lies in that protected folder. So is a command
 *   that names one by an absolute or `~/` path; that scan is best effort (no variables, no globs).
 * - A tool in `readTools` may read inside `root` and the `readable` folders; elsewhere it asks, and
 *   names the folders the user would have to allow. With `policy.folders`, it may read the machine's
 *   temp folders too: pi saves long command output there for the node to read back.
 * - Any other tool with a path writes: refused when `writes` is false, refused for the worktree's
 *   `.git`, and asks outside `root`. A write to a temp folder is refused, and names the node's own
 *   folder for temporary files, when it has one.
 * - `policy.folders.shared` opens the project's shared files to every node's reads, and the folder of
 *   the node's own tree to its writes. A write to another tree's folder asks, also inside `root`.
 * - Every string under a command-like key (`command`, `cmd`, `script`) runs through
 *   `policy.commands`; the first matching rule blocks or asks. With `policy.git`, each command
 *   also runs through the git guard: a push or leaving the node's branch blocks, remote and
 *   worktree changes ask. When `writes` is false, a command that changes files is refused too
 *   (`shell-writes.ts`).
 */
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBuildCommand } from "./push-guard";
import { shellWrite } from "./shell-writes";
import { inside, tempFolders } from "./temp-folders";
import type { NodePolicy } from "@/features/protocol/messages";
import { workFolderPath } from "@pi-canopy/shared/work-folders/work-folders";
import { ensureWorkFolder } from "./work-folder-disk";

export type GuardDecision =
  | { readonly kind: "allowed" }
  /** Runs only if the user approves (a card in the web). */
  | {
      readonly kind: "ask";
      readonly reason: string;
      /** Only when all it asks for is reading: the folders (or single files) it reads outside. */
      readonly readFolders?: readonly string[];
    }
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
/**
 * Where an absolute or `~/` path starts in a command: at its start, or after a space, a quote, an
 * operator, or the `=`, `:`, `,` and `@` of an argument such as `--file=/x` or `-d @/x`.
 */
const COMMAND_PATH_START = /(?<![^\s'"`=:,@(){}<>|;&])(?:\/|~(?=\/|$|[\s'"`;|&<>()]))/g;
/** A path up to the next space or operator; `\ ` is part of it. */
const UNQUOTED_PATH = /(?:\\.|[^\s'"`;|&<>()\\])+/y;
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

async function realFolder(path: string): Promise<string> {
  return realTarget(resolve(path));
}

/**
 * The paths a command names, each as its possible readings: up to the next space, and after a quote
 * also up to the closing quote (`"/a b/c"` is `/a` or `/a b/c`; `bash -c "/a b"` means the first).
 */
function commandPaths(command: string): string[][] {
  return [...command.matchAll(COMMAND_PATH_START)].map(({ index }) => {
    UNQUOTED_PATH.lastIndex = index;
    const word = UNQUOTED_PATH.exec(command)?.[0] ?? "";
    const readings = [word.replace(/\\(.)/g, "$1")];
    const quote = command[index - 1];
    if (quote === "'" || quote === '"') {
      const end = command.indexOf(quote, index);
      if (end !== -1) readings.push(command.slice(index, end));
    }
    return readings;
  });
}

/** Why the call may not run: the first path it names that is protected. */
async function protectedReason(args: {
  policy: NodePolicy;
  cwd: string;
  paths: readonly string[];
  commands: readonly string[];
}): Promise<string | undefined> {
  const { policy, cwd } = args;
  if (policy.protected === undefined || policy.protected.length === 0) return undefined;
  const root = await realFolder(policy.root);
  // The node can replace a folder inside its root with a link, so that one grants nothing.
  const granted = policy.readable.filter(
    (folder) => !inside(resolve(policy.root), resolve(folder)) && !inside(root, resolve(folder)),
  );
  const allowed = await Promise.all(granted.map(realFolder));
  const refused = (await Promise.all(policy.protected.map(realFolder))).map((folder) => ({
    folder,
    // A worktree under canopy's data folder is the node's own; `auth.json` in a project at `~` is not.
    allowed: inside(folder, root) ? [...allowed, root] : allowed,
  }));

  const named = [...args.paths.map((path) => [path]), ...args.commands.flatMap(commandPaths)];
  const seen = new Set<string>();
  for (const readings of named) {
    const key = readings.join("\0");
    if (seen.has(key)) continue;
    seen.add(key);
    const targets = await Promise.all(
      readings.map(async (reading) => {
        const path = toolTargetPath(cwd, reading);
        return { path, real: await realTarget(path) };
      }),
    );
    const hit = targets.find(({ real }) =>
      refused.some(
        (secret) =>
          inside(secret.folder, real) &&
          !targets.some((target) => secret.allowed.some((folder) => inside(folder, target.real))),
      ),
    );
    if (hit !== undefined) {
      return `${hit.path} is protected: no node may touch canopy's own files or the user's credentials`;
    }
  }
  return undefined;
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
  const secret = await protectedReason({ policy, cwd, paths, commands });
  if (secret !== undefined) return { kind: "blocked", reason: secret };

  let asked: GuardDecision = ALLOWED;
  for (const command of commands) {
    const rule = policy.commands.find((candidate) => new RegExp(candidate.pattern).test(command));
    if (rule) return { kind: rule.action === "block" ? "blocked" : "ask", reason: rule.reason };
    const change = policy.writes ? undefined : shellWrite(command);
    if (change !== undefined) return writeRefused(policy, `${change} would change files`);
    if (policy.git === undefined) continue;
    const git = checkBuildCommand(command, policy.git);
    if (git.kind === "rejected") return { kind: "blocked", reason: git.reason };
    if (git.kind === "ask" && asked.kind === "allowed") asked = git;
  }
  if (paths.length === 0) return asked;

  const root = await realFolder(policy.root);
  const reads = policy.readTools.includes(toolName);
  const temps = policy.folders === undefined ? [] : tempFolders();
  const shared = await sharedFolders(policy);
  const readable = reads
    ? [
        ...(await Promise.all(policy.readable.map(realFolder))),
        ...temps,
        ...(shared === undefined ? [] : [shared.all]),
      ]
    : [];
  let decision: GuardDecision = asked;
  const outside: string[] = [];
  for (const raw of paths) {
    const target = await realTarget(toolTargetPath(cwd, raw));
    const next = reads
      ? checkRead(root, readable, target)
      : await checkWrite({ policy, root, temps, shared, target });
    if (next.kind === "blocked") return next;
    if (next.kind === "ask") outside.push(target);
    if (next.kind === "ask" && decision.kind === "allowed") decision = next;
  }
  if (!reads || decision.kind !== "ask" || asked.kind !== "allowed") return decision;
  const folders = await Promise.all(outside.map(readFolder));
  const known = folders.filter((folder) => folder !== undefined);
  return known.length === folders.length
    ? { ...decision, readFolders: [...new Set(known)] }
    : decision;
}

/**
 * What to allow so that `target` can be read: its folder. Never the home folder or one above it: a
 * file there is allowed alone, and the folder itself not at all (undefined).
 */
async function readFolder(target: string): Promise<string | undefined> {
  const isFolder = await stat(target).then(
    (found) => found.isDirectory(),
    () => false,
  );
  const folder = isFolder ? target : dirname(target);
  if (!inside(folder, await realFolder(homedir()))) return folder;
  return isFolder ? undefined : target;
}

function checkRead(root: string, readable: readonly string[], target: string): GuardDecision {
  if (inside(root, target) || readable.some((folder) => inside(folder, target))) return ALLOWED;
  return { kind: "ask", reason: `reads ${target}, outside the node's worktree` };
}

type SharedFolders = {
  /** The shared files of every tree of the project. */
  readonly all: string;
  /** Those of the node's own tree. */
  readonly own: string | undefined;
};

/**
 * Only the checkout's links are resolved: when `.canopy` or `shared` is a link itself, no real
 * target is inside these paths, so it opens nothing.
 */
async function sharedFolders(policy: NodePolicy): Promise<SharedFolders | undefined> {
  const place = policy.folders?.shared;
  if (place === undefined) return undefined;
  const checkout = await realFolder(place.checkout);
  return {
    all: workFolderPath({ checkout, area: "shared" }),
    own:
      place.name === undefined
        ? undefined
        : workFolderPath({ checkout, area: "shared", name: place.name }),
  };
}

function writeRefused(policy: NodePolicy, what: string): GuardDecision {
  const next = policy.writeRefusal === undefined ? "" : `. ${policy.writeRefusal}`;
  return { kind: "blocked", reason: `this node only reads; ${what}${next}` };
}

async function checkWrite({
  policy,
  root,
  temps,
  shared,
  target,
}: {
  policy: NodePolicy;
  root: string;
  temps: readonly string[];
  shared: SharedFolders | undefined;
  target: string;
}): Promise<GuardDecision> {
  if (!policy.writes) return writeRefused(policy, `${target} would be written`);
  if (inside(join(root, ".git"), target)) {
    return {
      kind: "blocked",
      reason: `${target} is the worktree's git link; changing it detaches the worktree`,
    };
  }
  if (shared !== undefined && inside(shared.all, target)) {
    if (shared.own === undefined || !inside(shared.own, target)) {
      return { kind: "ask", reason: `writes ${target}, among the shared files of another session` };
    }
    const own = policy.folders?.shared;
    const made = own && (await ensureWorkFolder({ ...own, area: "shared" }, { create: true })).kind;
    return made === "ready"
      ? ALLOWED
      : { kind: "ask", reason: `writes ${target}, which canopy cannot use for shared files` };
  }
  if (inside(root, target)) return ALLOWED;
  const place = policy.folders?.scratch;
  if (place !== undefined && temps.some((folder) => inside(folder, target))) {
    // One that cannot be used is no place to send the node to.
    const scratch = await ensureWorkFolder({ ...place, area: "tmp" }, { create: true });
    if (scratch.kind === "ready") {
      return {
        kind: "blocked",
        reason:
          `${target} is in a temp folder. Your temporary files go in ${scratch.path}, which git ` +
          "ignores: use a path there instead",
      };
    }
  }
  return { kind: "ask", reason: `writes ${target}, outside the node's worktree` };
}
