/**
 * The repository paths one tool call changed, for the `wrote` hook (slice 35b). Runs only on a
 * run the server asked to watch: a tree where other live nodes own paths.
 *
 * - `write` and `edit` name their path (`toolArguments`).
 * - `read`, `grep`, `find` and `ls` change nothing.
 * - Any other tool (`bash`, an extension's tool) is checked with `git status` before and after the
 *   call (`status-records.ts`). Only this node writes in its worktree, so every new or different
 *   record belongs to the call, except paths a `write` or `edit` in the same run named: pi runs a
 *   turn's calls in parallel, so those can land between the two snapshots.
 *
 * Paths are relative to the worktree; a path outside it is dropped.
 */
import { execFile } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  changedPaths,
  parseStatus,
  STATUS_ARGS,
  type StatusRecords,
} from "@pi-canopy/shared/git/status-records";
import { toolArguments } from "./node-guard";

const run = promisify(execFile);

/** The worktree's status records; undefined when git fails (not a repository, git missing). */
export type ReadStatus = (cwd: string) => Promise<StatusRecords | undefined>;

export const gitStatus: ReadStatus = async (cwd) => {
  try {
    const { stdout } = await run("git", [...STATUS_ARGS], { cwd, maxBuffer: 16 * 1024 * 1024 });
    return parseStatus(stdout);
  } catch {
    return undefined;
  }
};

const NAMED_PATH_TOOLS = new Set(["write", "edit"]);
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);

export interface WriteWatch {
  /** Before a call runs: note a `write` or `edit` path, or record the status for other writers. */
  before(call: { toolCallId: string; toolName: string; input: unknown }): Promise<void>;
  /** After it ran: the paths it changed, repository-relative. */
  after(call: { toolCallId: string; toolName: string; input: unknown }): Promise<string[]>;
  /** Drops status taken for calls that never finished. */
  reset(): void;
}

export function createWriteWatch(input: { cwd: string; status?: ReadStatus }): WriteWatch {
  const { cwd, status = gitStatus } = input;
  const started = new Map<string, StatusRecords>();
  /** Paths `write` and `edit` named this run. */
  const named = new Set<string>();
  const namedPaths = (args: unknown) => [
    ...new Set(
      toolArguments(args)
        .paths.map(inWorktree)
        .filter((path) => path !== undefined),
    ),
  ];
  function inWorktree(raw: string): string | undefined {
    const path = relative(cwd, resolve(cwd, raw));
    if (path === "" || isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) {
      return undefined;
    }
    return path.split(sep).join("/");
  }
  return {
    async before({ toolCallId, toolName, input: args }) {
      // Noted before the call runs: a parallel call's status diff may already see its change.
      if (NAMED_PATH_TOOLS.has(toolName)) {
        for (const path of namedPaths(args)) named.add(path);
        return;
      }
      if (READ_ONLY_TOOLS.has(toolName)) return;
      const records = await status(cwd);
      if (records !== undefined) started.set(toolCallId, records);
    },
    async after({ toolCallId, toolName, input: args }) {
      if (NAMED_PATH_TOOLS.has(toolName)) return namedPaths(args);
      const start = started.get(toolCallId);
      started.delete(toolCallId);
      if (start === undefined) return [];
      const end = await status(cwd);
      return end === undefined ? [] : changedPaths(start, end).filter((path) => !named.has(path));
    },
    reset() {
      started.clear();
      named.clear();
    },
  };
}
