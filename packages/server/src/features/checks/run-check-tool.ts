/**
 * `run_check({ command, timeoutSeconds? })` (tree workflow U3): a Build node runs a test or check
 * command through the check queue, in its own worktree, at `adhoc` priority (not a gate). The command is one
 * program with arguments (`check-command.ts`), run with no shell and no model. The result shows the
 * outcome and the first 40 lines; the full log stays in a file the node can read.
 *
 * Stopping the run cancels the tool's context, which kills the command. Replay-safe: a check reads
 * the worktree, so a rerun after a crash only runs it again.
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { z } from "zod";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { parseCheckCommand } from "./check-command";
import type { CheckQueue, CheckResult } from "./check-queue";

export const RUN_CHECK_TOOL_NAME = "run_check";

/** The longest a check may run, in seconds. */
export const RUN_CHECK_MAX_TIMEOUT_SECONDS = 1_800;

export const RunCheckArgsSchema = z.strictObject({
  command: z.string().trim().min(1).max(2_000),
  timeoutSeconds: z.number().int().min(1).max(RUN_CHECK_MAX_TIMEOUT_SECONDS).optional(),
  force: z.boolean().optional(),
});

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(RunCheckArgsSchema, { io: "input" });
  return rest;
}

function failed(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** The result as the node reads it. */
export function checkResultText(result: CheckResult): string {
  const exit = result.timedOut
    ? "timed out"
    : result.exitCode === null
      ? "did not run"
      : `exit ${result.exitCode}`;
  const waited = result.waitedMs >= 1000 ? `, waited ${seconds(result.waitedMs)} in the queue` : "";
  const lines =
    result.reused === undefined
      ? [`${result.outcome}: ${result.command} (${exit}, ${seconds(result.durationMs)}${waited})`]
      : [
          `reused: ${result.command} (passed ${new Date(result.reused.at).toISOString()} by ${result.reused.callerRef ?? result.reused.label ?? "an earlier run"}, ${seconds(result.reused.durationMs)} run)`,
          "Rerun with force: true.",
        ];
  if (result.outcome === "env") {
    lines.push("The environment, not the code, looks broken: say so instead of changing code.");
  }
  if (result.head !== "") lines.push(result.head);
  if (result.moreLines > 0) {
    lines.push(`… ${result.moreLines} more lines in ${result.logPath}`);
  } else {
    lines.push(`Full log: ${result.logPath}`);
  }
  return lines.join("\n");
}

export function createRunCheckTool(queue: CheckQueue): ToolRegistration {
  return defineTool({
    name: RUN_CHECK_TOOL_NAME,
    description:
      "Run a test or check command (vitest, pnpm test, tsc -b, playwright, ...) in your worktree. " +
      "It waits its turn with the other nodes' checks, so the machine stays responsive. One " +
      "program with arguments: no cd, &&, pipes or $(...). Scope it to the files you changed. " +
      "Returns pass, fail or env (the environment is broken), with the first 40 lines of output " +
      "and the path of the full log. Pass force: true to rerun instead of reusing a prior pass.",
    parameters: parameters(),
    replay: "safe",
    execute: async (rawArgs, api, context) => {
      const args = RunCheckArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      const parsed = parseCheckCommand(args.data.command);
      if (!parsed.ok) return failed(`${parsed.reason}. Send one command per run_check call.`);
      const threadId = String(api.conversationId);
      const doc = ThreadDocSchema.safeParse(await api.snapshot(ThreadDocs, threadId, context));
      const worktree = doc.success ? doc.data.build?.worktree : undefined;
      if (worktree === undefined) return failed("run_check works only in a Build node.");
      const result = await queue.run({
        argv: parsed.argv,
        cwd: worktree,
        priority: "adhoc",
        callerRef: `thread:${threadId}`,
        ...(args.data.force === true ? { force: true } : {}),
        ...(args.data.timeoutSeconds === undefined
          ? {}
          : { timeoutSeconds: args.data.timeoutSeconds }),
        context,
      });
      return {
        output: [{ type: "text", text: checkResultText(result) }],
        details: {
          outcome: result.outcome,
          exitCode: result.exitCode,
          logPath: result.logPath,
          waitedMs: result.waitedMs,
          ...(result.reused === undefined ? {} : { reused: result.reused }),
          ...(result.contended === undefined
            ? {}
            : {
                contended: {
                  overlapped: [...result.contended.overlapped],
                  firstExitCode: result.contended.firstExitCode,
                },
              }),
        },
      };
    },
  });
}
