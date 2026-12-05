/**
 * `run({ argv })` for discuss threads (spec §8, §12.2): a command, run without a shell in the
 * thread's scratch worktree, with a timeout, bounded output, and a scrubbed environment.
 *
 * An allowlisted command runs at once. Any other command waits for the user's approval
 * (`@pi-canopy/shared/threads/approval`): {@link createRunApprovalHook} parks the call in
 * `beforeTool`, and `execute` runs the argv as given once the approval is in the call's task.
 * An empty argv or a NUL byte never runs.
 */
import { NO_REPOSITORY } from "./read-tools";
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { hook, type HookRegistration, ToolTask } from "@earendil-works/pi-durable";
import type { OutsideReadRequestDetails } from "@pi-canopy/shared/api/endpoints";
import { RunCommandSchema } from "@pi-canopy/shared/projects/settings";
import { APPROVAL_DETAIL_MAX, type ApprovalRequest } from "@pi-canopy/shared/threads/approval";
import { z } from "zod";
import type { CheckQueue } from "@/features/checks/check-queue";
import { findHeavyCommand } from "@/features/checks/heavy-command";
import { checkResultText } from "@/features/checks/run-check-tool";
import { approvalAnswer, approvalGate } from "../approvals/approval-gate";
import { type ApprovalGrants, grantCheck } from "../approvals/approval-grants";
import {
  type ArgvDecision,
  checkRunArgv,
  describeAllowlist,
  type OutsideArgs,
  type RunAllowlist,
} from "./argv-policy";
import { stream } from "./exec";
import {
  buildDenyList,
  deniedWithin,
  outsideRequest,
  resolveOutsidePath,
  RG_SECRET_GLOBS,
  type OutsideAccess,
} from "./outside-paths";
import { isWithin } from "./paths";
import type { ResolveOutsideAccess } from "./read-tools";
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
}) => Promise<
  | {
      readonly scratch: ScratchTarget;
      readonly allowlist: RunAllowlist;
      /** Tree-roles FR-DE3: run here, the node's edit worktree, instead of a scratch worktree. */
      readonly worktree?: string;
    }
  | undefined
>;

const NO_OUTSIDE_ARGS: OutsideArgs = { args: [], optionsAt: 0 };

type Details = { readonly exitCode: number | null; readonly cwd: string };
type Output = ToolExecutionResult<Details | OutsideReadRequestDetails>;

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

/** The argv as one line for the user: tokens with spaces or quotes are JSON-quoted. */
function formatArgv(argv: readonly string[]): string {
  return argv
    .map((token) => (token === "" || /[\s"'\\]/.test(token) ? JSON.stringify(token) : token))
    .join(" ")
    .slice(0, APPROVAL_DETAIL_MAX);
}

/**
 * The approval `argv` needs: undefined when the allowlist covers it, or when it may never run.
 * `beforeTool` and `execute` both build it, so the gate and the tool read the same signal key.
 */
export function runApprovalRequest(input: {
  readonly callId: string;
  readonly argv: readonly string[];
  readonly allowlist: RunAllowlist;
}): ApprovalRequest | undefined {
  const decision = checkRunArgv(input.argv, input.allowlist);
  if (decision.ok || decision.hard === true) return undefined;
  const savable = RunCommandSchema.safeParse(input.argv);
  // The argv rides in the signal key, so it stays as short as `detail` may be.
  const fits = savable.success && JSON.stringify(savable.data).length <= APPROVAL_DETAIL_MAX;
  return {
    callId: input.callId,
    tool: "run",
    reason: decision.reason,
    detail: formatArgv(input.argv),
    // Only an argv the project could save, so the card offers "Always allow" only for those.
    ...(fits && savable.success ? { argv: savable.data } : {}),
  };
}

/** The `beforeTool` hook that parks a `run` call off the allowlist until the user answers. */
export function createRunApprovalHook(
  resolveTarget: ResolveRunTarget,
  grants?: Pick<ApprovalGrants, "covers">,
): HookRegistration {
  return hook(ToolTask, {
    beforeTool: async (call, api, context) => {
      if (call.name !== "run") return undefined;
      const args = RunArgs.safeParse(call.arguments);
      if (!args.success) return undefined; // `execute` reports the bad arguments.
      const target = await resolveTarget({ conversationId: api.conversationId, context });
      if (target === undefined) return undefined;
      const request = runApprovalRequest({
        callId: call.id,
        argv: args.data.argv,
        allowlist: target.allowlist,
      });
      return request === undefined
        ? undefined
        : approvalGate(api, request, context, grantCheck(grants, String(api.conversationId)));
    },
  });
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

/**
 * Check `rg`'s outside-path arguments. Any secret refuses the call; any folder not yet granted asks
 * for the outermost one; otherwise each argument becomes its real path and the name-based secret
 * exclusions are added after the model's options.
 */
async function resolveOutsideArgs(input: {
  readonly exec: readonly [string, ...string[]];
  readonly outside: OutsideArgs;
  readonly access: OutsideAccess | undefined;
  readonly repoPath: string;
}): Promise<
  | { readonly kind: "exec"; readonly exec: readonly [string, ...string[]] }
  | { readonly kind: "done"; readonly output: Output }
> {
  const { outside, access } = input;
  if (outside.args.length === 0) return { kind: "exec", exec: input.exec };
  if (access === undefined) {
    return { kind: "done", output: fail("Paths outside the repository are not available here.") };
  }
  const deny = await buildDenyList(access);
  const exec = [...input.exec];
  let request: { readonly path: string; readonly dir: string } | undefined;
  for (const arg of outside.args) {
    const resolved = await resolveOutsidePath({ raw: arg.raw, access, repoPath: input.repoPath });
    switch (resolved.kind) {
      case "refused":
        return { kind: "done", output: fail(resolved.reason) };
      case "request":
        if (request === undefined || resolved.dir.length < request.dir.length) request = resolved;
        break;
      case "allowed": {
        const secret = resolved.isDirectory ? deniedWithin(resolved.path, deny) : undefined;
        if (secret !== undefined) {
          return {
            kind: "done",
            output: fail(
              `${arg.raw} contains the secret path ${secret}; search a folder that does not contain it.`,
            ),
          };
        }
        exec[arg.index] = resolved.path;
        break;
      }
      default: {
        const _exhaustive: never = resolved;
        return { kind: "done", output: fail(`Unknown resolution: ${String(_exhaustive)}`) };
      }
    }
  }
  if (request !== undefined) {
    return { kind: "done", output: outsideRequest(request.path, request.dir) };
  }
  exec.splice(outside.optionsAt, 0, ...RG_SECRET_GLOBS);
  const [program, ...rest] = exec;
  if (program === undefined) return { kind: "done", output: fail("argv is empty.") };
  return { kind: "exec", exec: [program, ...rest] };
}

export function createRunTool(input: {
  readonly resolveTarget: ResolveRunTarget;
  /** Absent: outside paths are refused. */
  readonly resolveOutside?: ResolveOutsideAccess;
  readonly worktrees: ScratchWorktrees;
  readonly limits?: RunLimits;
  /** Tree-roles FR-S3: heavy test commands wait their turn here. Absent: they run at once. */
  readonly checks?: CheckQueue;
  /** Approvals the user granted for the whole tree; must match the approval hook's. */
  readonly grants?: Pick<ApprovalGrants, "covers">;
  /** The environment that tags a command's processes as the thread's, so they can be stopped. */
  readonly processEnv?: (threadId: string) => Readonly<Record<string, string>>;
}): ToolRegistration {
  const limits = input.limits ?? DEFAULT_RUN_LIMITS;
  return defineTool({
    name: "run",
    description:
      "Run a command in a scratch checkout of this thread's commit; edits there are not kept. " +
      "Runs at once: git log|show|diff|status|blame|ls-files|rev-parse|grep, rg, and the " +
      "repository's root package.json scripts and justfile recipes named test, typecheck, lint, " +
      "check, ci, build or *:check (e.g. `pnpm test path/to/a.test.ts`, `just ci`). Package " +
      "scripts take extra arguments; just recipes do not. Any other command waits for the " +
      "user's approval. argv runs without a shell. Test runs (vitest, pnpm test, tsc -b, ...) " +
      "wait their turn with other threads' checks and return pass, fail or env with the first " +
      "lines and a log path. rg may also search absolute or ~/ folders " +
      "the user allowed. " +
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
      if (target === undefined) return fail(NO_REPOSITORY);
      const checked = checkRunArgv(args.data.argv, target.allowlist);
      let decision: Extract<ArgvDecision, { ok: true }>;
      if (checked.ok) {
        decision = checked;
      } else {
        const request = runApprovalRequest({
          callId: api.callId,
          argv: args.data.argv,
          allowlist: target.allowlist,
        });
        const approved =
          request !== undefined &&
          (await approvalAnswer(
            api,
            request,
            context,
            grantCheck(input.grants, String(api.conversationId)),
          )) === true;
        const [program, ...rest] = args.data.argv;
        if (!approved || program === undefined) {
          return fail(
            `${checked.reason}\nAllowed commands: ${describeAllowlist(target.allowlist)}.`,
          );
        }
        // The user approved this exact argv: run it as given, with no path or outside rewrites.
        const argv: readonly [string, ...string[]] = [program, ...rest];
        decision = { ok: true, argv, exec: argv, pathArgs: [], outside: NO_OUTSIDE_ARGS };
      }
      const resolved = await resolveOutsideArgs({
        exec: decision.exec,
        outside: decision.outside,
        access:
          decision.outside.args.length === 0
            ? undefined
            : await input.resolveOutside?.({ conversationId: api.conversationId, context }),
        repoPath: target.scratch.repoPath,
      });
      if (resolved.kind === "done") return resolved.output;
      const worktree =
        target.worktree === undefined
          ? await input.worktrees.ensure(target.scratch, context)
          : { ok: true as const, path: target.worktree, notice: undefined };
      if (!worktree.ok) return fail(worktree.reason);
      if (worktree.notice !== undefined) api.output(`${worktree.notice}\n`);
      const escaped = await checkRealPaths(worktree.path, decision.pathArgs);
      if (escaped !== undefined) return fail(escaped);
      const [program, ...rest] = resolved.exec;
      const heavy =
        input.checks !== undefined &&
        program !== undefined &&
        (findHeavyCommand(resolved.exec.join(" ")) !== undefined ||
          (await input.checks.isHeavy({ argv: [program, ...rest], cwd: worktree.path })));
      if (heavy && input.checks !== undefined && program !== undefined) {
        const checked = await input.checks.run({
          argv: [program, ...rest],
          cwd: worktree.path,
          priority: "adhoc",
          context,
        });
        api.output(checkResultText(checked));
        return {
          isError: checked.outcome !== "pass",
          details: { exitCode: checked.exitCode, cwd: worktree.path },
        };
      }

      const result = await stream({
        argv: resolved.exec,
        cwd: worktree.path,
        timeoutSeconds: limits.timeoutSeconds,
        window: api.outputWindow,
        sink: (text, skipped) => api.output(text, skipped),
        ...(input.processEnv === undefined
          ? {}
          : { env: input.processEnv(String(api.conversationId)) }),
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
