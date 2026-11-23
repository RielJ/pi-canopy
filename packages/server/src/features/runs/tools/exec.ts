/**
 * Process execution for the discuss tools. Both helpers take an argv array and never use a shell.
 *
 * - `capture` (read tools, scratch setup): `node:child_process.execFile` with `encoding: "buffer"`,
 *   so binary blobs (images) survive, and `maxBuffer` as the output cap.
 * - `stream` (`run`): pi-durable's `NodeExecutionEnv.exec`, which runs an argv without a shell,
 *   kills the whole process group on timeout or abort, and honours the tool's `outputWindow`
 *   (dist/env/index.d.ts:294-301, dist/env/node.js:742-747, :214-231).
 */
import { execFile } from "node:child_process";
import type { Context } from "@earendil-works/chord/context";
import type {
  ExecutionErrorCode,
  ShellOutputSkip,
  ShellOutputWindow,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";

/** Environment variables a child may inherit. Anything else, secrets included, is dropped. */
const PASSTHROUGH_ENV: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TZ",
]);

/** Names that look like credentials. Checked even for passthrough names, as a second guard. */
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|SESSION/i;

/**
 * Values forced on every child: no pager, no prompts, no colour, no optional index writes, and no
 * system or global git config (a user's `core.pager`, `diff.external`, or aliases cannot run).
 */
const FORCED_ENV: Readonly<Record<string, string>> = {
  GIT_PAGER: "cat",
  PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  NO_COLOR: "1",
  TERM: "dumb",
};

/** The environment a child process gets: an allowlist of `source` plus `FORCED_ENV`. */
export function scrubbedEnv(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || !PASSTHROUGH_ENV.has(name) || SECRET_NAME.test(name)) continue;
    env[name] = value;
  }
  return { ...env, ...FORCED_ENV };
}

export type CaptureResult =
  | {
      readonly kind: "exited";
      readonly exitCode: number;
      readonly stdout: Buffer;
      readonly stderr: string;
      /** stdout passed `maxStdoutBytes`; the process was killed and stdout cut there. */
      readonly truncated: boolean;
    }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Run `argv` in `cwd` with `node:child_process.execFile` (no shell) and collect stdout bytes and
 * stderr text. Once stdout passes `maxStdoutBytes`, Node kills the process and hands back stdout cut
 * at the limit (`ERR_CHILD_PROCESS_STDIO_MAXBUFFER`); the result is then marked truncated.
 */
export function capture(input: {
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  readonly maxStdoutBytes: number;
  readonly timeoutMs: number;
  readonly context: Context;
}): Promise<CaptureResult> {
  const [program, ...args] = input.argv;
  return new Promise((resolve) => {
    execFile(
      program,
      args,
      {
        cwd: input.cwd,
        env: scrubbedEnv(),
        encoding: "buffer",
        maxBuffer: input.maxStdoutBytes,
        timeout: input.timeoutMs,
        killSignal: "SIGKILL",
        windowsHide: true,
        ...(input.context.abortSignal === undefined ? {} : { signal: input.context.abortSignal }),
      },
      (error, stdout, stderr) => {
        const stderrText = stderr.toString("utf8");
        if (error === null) {
          resolve({ kind: "exited", exitCode: 0, stdout, stderr: stderrText, truncated: false });
          return;
        }
        if (
          error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
          stdout.length >= input.maxStdoutBytes
        ) {
          resolve({ kind: "exited", exitCode: 0, stdout, stderr: stderrText, truncated: true });
          return;
        }
        if (typeof error.code === "number") {
          resolve({
            kind: "exited",
            exitCode: error.code,
            stdout,
            stderr: stderrText,
            truncated: false,
          });
          return;
        }
        const reason =
          error.killed && error.name !== "AbortError"
            ? `timed out after ${input.timeoutMs} ms`
            : error.message;
        resolve({ kind: "failed", message: reason });
      },
    );
  });
}

/** One shared environment: `exec` takes its `cwd` per call, and `cleanup` is never called per request. */
const shell = new NodeExecutionEnv({ cwd: process.cwd() });

export type StreamResult =
  | { readonly kind: "exited"; readonly exitCode: number }
  | { readonly kind: "failed"; readonly code: ExecutionErrorCode; readonly message: string };

/**
 * Run `argv` in `cwd` and pass stdout and stderr, interleaved, to `sink` as they arrive. With
 * `window`, the environment may skip output the caller would drop and reports it as `skipped`.
 */
export async function stream(input: {
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  readonly timeoutSeconds: number;
  readonly window: ShellOutputWindow | undefined;
  readonly sink: (text: string, skipped: ShellOutputSkip | undefined) => void;
  readonly context: Context;
}): Promise<StreamResult> {
  const result = await shell.exec(
    input.argv,
    {
      cwd: input.cwd,
      env: scrubbedEnv(),
      inheritEnv: false,
      timeout: input.timeoutSeconds,
      ...(input.window === undefined ? {} : { window: input.window }),
      onOutput: (text, _context, info) => input.sink(text, info.skipped),
    },
    input.context,
  );
  if (result.ok) return { kind: "exited", exitCode: result.value.exitCode };
  return { kind: "failed", code: result.error.code, message: result.error.message };
}
