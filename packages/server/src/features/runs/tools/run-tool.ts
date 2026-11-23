/**
 * `run({ argv })` for discuss threads (spec §8, §12.2): an allowlisted command, run without a shell
 * in the thread's scratch worktree, with a timeout, bounded output, and a scrubbed environment.
 */
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import { checkRunArgv, describeAllowlist, type RunAllowlist } from "./argv-policy";
import { stream } from "./exec";
import { isWithin } from "./paths";
import { toolParameters } from "./schema";
import type { ScratchTarget, ScratchWorktrees } from "./scratch";

export type RunLimits = {
  readonly timeoutSeconds: number;
  /** Bytes and lines of output the model sees; the tail is kept. */
  readonly maxBytes: number;
  readonly maxLines: number;
};

export const DEFAULT_RUN_LIMITS: RunLimits = {
  timeoutSeconds: 600,
  maxBytes: 50 * 1024,
  maxLines: 2000,
};

/** The scratch worktree and allowlist for the calling conversation; undefined when it is not a discuss thread. */
export type ResolveRunTarget = (input: {
  readonly conversationId: ConversationId;
  readonly context: Context;
}) => Promise<{ readonly scratch: ScratchTarget; readonly allowlist: RunAllowlist } | undefined>;

type Details = { readonly exitCode: number | null; readonly cwd: string };
type Output = ToolExecutionResult<Details>;

const RunArgs = z.strictObject({
  argv: z
    .array(z.string())
    .min(1)
    .describe(
      'Program and arguments, e.g. ["git", "log", "-5", "--oneline"]. No shell: pipes, ;, and $() are literal.',
    ),
});

function fail(text: string): Output {
  return { output: [{ type: "text", text }], isError: true };
}

/** Reject arguments that name an existing file whose real path leaves the worktree (a symlink out). */
async function checkRealPaths(cwd: string, args: readonly string[]): Promise<string | undefined> {
  const root = await realpath(cwd);
  for (const arg of args) {
    const candidate = resolve(root, arg);
    try {
      await lstat(candidate);
    } catch {
      continue; // Not a path that exists: a pattern, revision, or missing file.
    }
    let real: string;
    try {
      real = await realpath(candidate);
    } catch {
      return `"${arg}" is a broken symlink.`;
    }
    if (!isWithin(root, real)) return `"${arg}" resolves outside the worktree.`;
  }
  return undefined;
}

export function createRunTool(input: {
  readonly resolveTarget: ResolveRunTarget;
  readonly worktrees: ScratchWorktrees;
  readonly limits?: RunLimits;
}): ToolRegistration {
  const limits = input.limits ?? DEFAULT_RUN_LIMITS;
  return defineTool({
    name: "run",
    description:
      "Run an allowlisted command in this thread's scratch worktree (a detached checkout of the thread's commit; " +
      "your edits there are not saved). Allowed: git log|show|diff|status|blame|ls-files|rev-parse|grep, rg, and " +
      "the repository's configured test and typecheck commands. argv is passed without a shell. " +
      `Output keeps the last ${limits.maxLines} lines; timeout ${limits.timeoutSeconds} s.`,
    parameters: toolParameters(RunArgs),
    // Not replayed: configured test and typecheck commands may be slow or touch state outside the
    // worktree (ports, caches, databases), so a silent rerun after a restart is wrong. The model gets
    // an `interrupted` error and decides whether to call again.
    replay: "unsafe",
    outputLimits: { maxBytes: limits.maxBytes, maxLines: limits.maxLines, retain: "tail" },
    execute: async (rawArgs, api, context) => {
      const args = RunArgs.safeParse(rawArgs);
      if (!args.success) return fail(z.prettifyError(args.error));
      const target = await input.resolveTarget({ conversationId: api.conversationId, context });
      if (target === undefined) return fail("run is only available in discuss threads.");
      const decision = checkRunArgv(args.data.argv, target.allowlist);
      if (!decision.ok) {
        return fail(
          `${decision.reason}\nAllowed commands: ${describeAllowlist(target.allowlist)}.`,
        );
      }
      const worktree = await input.worktrees.ensure(target.scratch, context);
      if (!worktree.ok) return fail(worktree.reason);
      const escaped = await checkRealPaths(worktree.path, decision.pathArgs);
      if (escaped !== undefined) return fail(escaped);

      const result = await stream({
        argv: decision.exec,
        cwd: worktree.path,
        timeoutSeconds: limits.timeoutSeconds,
        window: api.outputWindow,
        sink: (text, skipped) => api.output(text, skipped),
        context,
      });
      switch (result.kind) {
        case "exited":
          if (api.retainedOutput().text === "") api.output("(no output)");
          api.output(`\n[exit code ${result.exitCode}]`);
          return {
            isError: result.exitCode !== 0,
            details: { exitCode: result.exitCode, cwd: worktree.path },
          };
        case "failed":
          api.output(
            result.code === "timeout"
              ? `\n[timed out after ${limits.timeoutSeconds} s; the process was killed]`
              : `\n[${result.code}: ${result.message}]`,
          );
          return { isError: true, details: { exitCode: null, cwd: worktree.path } };
        default: {
          const _exhaustive: never = result;
          return fail(`Unknown result: ${JSON.stringify(_exhaustive)}`);
        }
      }
    },
  });
}
