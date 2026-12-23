/**
 * The git runner for server-side git calls. Like the discuss tools (M1.4) it
 * uses `node:child_process.execFile` with an argv array and no shell, and the discuss tools'
 * scrubbed environment: no system or global git config, no pager, no prompts.
 *
 * Every call also gets `-c` overrides, which beat the repository's own config: no hooks (a
 * `post-checkout` on `worktree add` or a `pre-merge-commit` on a dependency merge would run a
 * program the user did not ask for), no fsmonitor program, and no commit signing (a signing
 * program can wait for a passphrase forever).
 */
import { execFile } from "node:child_process";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

const READ_TIMEOUT_MS = 120_000;
/**
 * The commands that only read, whatever their arguments. Any other can hold a lock, and killing it
 * leaves an `index.lock` or a half-made worktree behind, so it runs until it ends.
 */
const READ_ONLY: ReadonlySet<string> = new Set([
  "cat-file",
  "check-ref-format",
  "diff",
  "diff-tree",
  "for-each-ref",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "rev-list",
  "rev-parse",
  "show",
  "status",
]);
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
  /** Kills the git process when aborted. Only for commands that read. */
  readonly signal?: AbortSignal | undefined;
  /** Written to the command's standard input. */
  readonly stdin?: string;
  /** `latin1` keeps every byte of the output as one character, for output that is not all text. */
  readonly encoding?: "utf8" | "latin1";
  /**
   * Reads the user's global git config too. Only for the user's own checkout, where their identity,
   * ignore file and filters count. The overrides above still win.
   */
  readonly userConfig?: boolean;
}): Promise<GitResult> {
  const { signal } = input;
  const { GIT_CONFIG_GLOBAL: noConfig = "/dev/null", ...scrubbed } = scrubbedEnv();
  const config = input.userConfig === true ? {} : { GIT_CONFIG_GLOBAL: noConfig };
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      [...SAFE_FLAGS, ...input.args],
      {
        cwd: input.cwd,
        env: { ...scrubbed, ...config, ...input.env },
        encoding: input.encoding ?? "utf8",
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: READ_ONLY.has(input.args[0] ?? "") ? READ_TIMEOUT_MS : 0,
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
    if (input.stdin !== undefined) {
      // Git can exit before it read everything; its exit code tells what went wrong.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input.stdin);
    }
  });
}

/** A one-line description of a failed git call, for `failed` results. */
export function describeFailure(args: readonly string[], result: GitResult): string {
  const command = `git ${args.join(" ")}`;
  if (result.kind === "exit") return `${command} exited ${result.exitCode}: ${result.stderr}`;
  if (result.kind === "failed") return `${command} failed: ${result.message}`;
  return `${command} succeeded`;
}
