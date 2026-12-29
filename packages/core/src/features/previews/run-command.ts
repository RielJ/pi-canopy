/** Runs a project's shell command to its end and keeps the end of its output. */
import { stripVTControlCharacters } from "node:util";
import { previewEnv, spawnPreview } from "./preview-process";

const KEPT_LINE_LENGTH = 300;

export type CommandFailure = {
  readonly command: string;
  /** `ended with exit code 1`, `was stopped after 600 s`. */
  readonly how: string;
  /** False when it was stopped or killed: what it would have found is not known. */
  readonly isFinished: boolean;
  /** Its last lines; empty when it printed nothing. */
  readonly output: string;
};

/** Why the command failed; undefined when it worked. An aborted one counts as failed. */
export async function runCommand({
  command,
  cwd,
  timeoutMs,
  keptLines,
  keptLineLength = KEPT_LINE_LENGTH,
  signal,
}: {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly keptLines: number;
  readonly keptLineLength?: number;
  readonly signal?: AbortSignal;
}): Promise<CommandFailure | undefined> {
  if (signal?.aborted === true) {
    return { command, how: "was stopped", isFinished: false, output: "" };
  }
  const lines: string[] = [];
  const child = spawnPreview({
    command,
    cwd,
    // Package managers and test runners ask nothing when they run in CI.
    env: previewEnv({ CI: "true" }),
    onLine(line) {
      const text = stripVTControlCharacters(line).trimEnd().slice(0, keptLineLength);
      if (text === "") return;
      lines.push(text);
      if (lines.length > keptLines) lines.shift();
    },
  });
  const cut = Promise.withResolvers<"late" | "aborted">();
  const timer = setTimeout(() => cut.resolve("late"), timeoutMs);
  const onAbort = () => cut.resolve("aborted");
  signal?.addEventListener("abort", onAbort, { once: true });
  const ended = await Promise.race([child.exited, cut.promise]);
  clearTimeout(timer);
  signal?.removeEventListener("abort", onAbort);
  // Also after a normal end: the command can leave a process behind.
  await child.stop();
  const output = lines.join("\n");
  if (ended === "aborted") return { command, how: "was stopped", isFinished: false, output };
  if (ended === "late") {
    const how = `was stopped after ${Math.round(timeoutMs / 1000)} s`;
    return { command, how, isFinished: false, output };
  }
  if (ended.code === 0) return undefined;
  const how = ended.error ?? `ended with ${ended.signal ?? `exit code ${ended.code}`}`;
  return { command, how, isFinished: ended.code !== null, output };
}
