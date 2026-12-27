/**
 * Runs commands that clash with others on this machine, such as browser tests, one at a time. Which
 * ones clash, and the locks, belong to the user's `pi-check`, so canopy nodes also take turns with
 * the user's own pi sessions. Without `pi-check`, or when it fails, a command runs as it is.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { quote } from "shell-quote";
import { z } from "zod";

const RESOLVE_TIMEOUT_MS = 5_000;
/** `pi-check run` uses the same limit when it gets none. */
const DEFAULT_TIMEOUT_S = 600;
/** Added to the call's time limit for the wait; `pi-check` still stops the command at its own. */
const WAIT_ALLOWANCE_S = 900;

const Resolved = z.object({ classification: z.object({ kind: z.string() }) });
const run = promisify(execFile);

export interface ShellCall {
  command: string;
  /** Seconds. */
  timeout?: number | undefined;
}

export function piCheckPath(agentDir: string): string {
  return process.env["PI_CHECK_BIN"] ?? join(agentDir, "bin", "pi-check");
}

/** The call to run in place of `call`, or undefined when it clashes with nothing. */
export async function takeTurns(
  call: ShellCall,
  { piCheck, cwd, sessionKey }: { piCheck: string; cwd: string; sessionKey: string },
): Promise<ShellCall | undefined> {
  // The user's own switch, and a command that already goes through it.
  if (/(?:^|\s)PI_CHECK=off(?:\s|$)|\bpi-check\b/.test(call.command)) return undefined;
  if (!existsSync(piCheck)) return undefined;
  try {
    const { stdout } = await run(
      piCheck,
      ["resolve", "--cwd", cwd, "--", "bash", "-c", call.command],
      { timeout: RESOLVE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
    );
    if (Resolved.parse(JSON.parse(stdout)).classification.kind !== "conflict") return undefined;
  } catch {
    return undefined;
  }
  const timeout = call.timeout ?? DEFAULT_TIMEOUT_S;
  const words = [
    piCheck,
    "run",
    "--caller",
    "canopy-node",
    "--caller-ref",
    sessionKey,
    "--label",
    call.command.replaceAll(/\s+/g, " ").slice(0, 120),
    "--cwd",
    cwd,
    "--timeout",
    String(timeout),
    // A browser command must run, not answer with an earlier result.
    "--force",
    "--",
    "bash",
    "-c",
    call.command,
  ];
  return { command: quote(words), timeout: timeout + WAIT_ALLOWANCE_S };
}
