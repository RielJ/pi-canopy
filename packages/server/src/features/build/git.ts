/**
 * The git runner for the server-side build steps (spec §6.6). Like the discuss tools (M1.4) it
 * uses `node:child_process.execFile` with an argv array and no shell, and the discuss tools'
 * scrubbed environment: no system or global git config, no pager, no prompts.
 *
 * Every call also gets `-c` overrides, which beat the repository's own config: no hooks (a
 * `post-checkout` on `worktree add` or a `pre-merge-commit` on a dependency merge would run a
 * program the user did not ask for), no fsmonitor program, and no commit signing (a signing
 * program can wait for a passphrase forever).
 */
import { execFile } from "node:child_process";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

const GIT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const SAFE_FLAGS: readonly string[] = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.pager=cat",
  "commit.gpgSign=false",
  "tag.gpgSign=false",
].flatMap((pair) => ["-c", pair]);

export type GitResult =
  | { readonly kind: "ok"; readonly stdout: string }
  | {
      readonly kind: "exit";
      readonly exitCode: number;
      readonly stderr: string;
      /** What git printed before exiting; `git merge-tree` lists conflicts here with exit 1. */
      readonly stdout: string;
    }
  | { readonly kind: "failed"; readonly message: string };

/** Run `git <args>` in `cwd`. `env` adds variables on top of the scrubbed environment. */
export function runGit(input: {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly context?: Context;
}): Promise<GitResult> {
  const signal = (input.context ?? BACKGROUND_CONTEXT).abortSignal;
  return new Promise((resolve) => {
    execFile(
      "git",
      [...SAFE_FLAGS, ...input.args],
      {
        cwd: input.cwd,
        env: { ...scrubbedEnv(), ...input.env },
        encoding: "utf8",
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: GIT_TIMEOUT_MS,
        killSignal: "SIGKILL",
        windowsHide: true,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout, stderr) => {
        if (error === null) resolve({ kind: "ok", stdout });
        else if (typeof error.code === "number")
          resolve({ kind: "exit", exitCode: error.code, stderr: stderr.trim(), stdout });
        else resolve({ kind: "failed", message: error.message });
      },
    );
  });
}

/** A one-line description of a failed git call, for `failed` results. */
export function describeFailure(args: readonly string[], result: GitResult): string {
  const command = `git ${args.join(" ")}`;
  if (result.kind === "exit") return `${command} exited ${result.exitCode}: ${result.stderr}`;
  if (result.kind === "failed") return `${command} failed: ${result.message}`;
  return `${command} succeeded`;
}
