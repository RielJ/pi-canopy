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
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

export { scrubbedEnv };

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
  /** Added to the scrubbed environment, e.g. the node's process tag (`processes/node-processes`). */
  readonly env?: Readonly<Record<string, string>>;
  readonly context: Context;
}): Promise<StreamResult> {
  const result = await shell.exec(
    input.argv,
    {
      cwd: input.cwd,
      env: { ...scrubbedEnv(), ...input.env },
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
