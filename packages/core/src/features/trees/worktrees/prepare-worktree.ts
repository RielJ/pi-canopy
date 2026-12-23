/**
 * Gets a new worktree ready the way its project says (pi-kit PS-5): copies the listed files from the
 * main checkout, then runs the install command. What goes wrong is told, never thrown: the folder
 * is usable without it, and the node working there can put it right.
 */
import { constants, type Stats } from "node:fs";
import { copyFile, lstat, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import { previewEnv, spawnPreview } from "@/features/previews/preview-process";
import { runGit } from "@/lib/git/run-git";

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const KEPT_LINES = 15;
const KEPT_LINE_LENGTH = 300;

const missing = (): undefined => undefined;

/** Why `file` was not copied; undefined when it was, or when the worktree has it already. */
async function copyOne(args: {
  readonly repoPath: string;
  readonly path: string;
  readonly file: string;
}): Promise<string | undefined> {
  const { repoPath, path, file } = args;
  const from = join(repoPath, file);
  const to = join(path, file);
  if ((await lstat(to).catch(missing)) !== undefined) return undefined;
  const source: Stats | undefined = await stat(from).catch(missing);
  if (source === undefined) return `\`${file}\` is not in the main checkout.`;
  if (!source.isFile()) return `\`${file}\` is not a file.`;
  // Landing commits everything git does not ignore, and this can be a secret. Git also refuses a
  // path that goes through a link, which could leave the worktree.
  const ignored = await runGit({ cwd: path, args: ["check-ignore", "--quiet", "--", file] });
  if (ignored.kind !== "ok") {
    return `\`${file}\` was not copied: git does not ignore it, so it would be committed.`;
  }
  try {
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to, constants.COPYFILE_EXCL);
    return undefined;
  } catch (error) {
    return `\`${file}\` was not copied: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Why the install failed, with the end of its output; undefined when it worked. */
async function install(args: {
  readonly command: string;
  readonly path: string;
  readonly timeoutMs: number;
}): Promise<string | undefined> {
  const { command, path, timeoutMs } = args;
  const lines: string[] = [];
  const child = spawnPreview({
    command,
    cwd: path,
    // Package managers ask nothing when they run in CI.
    env: previewEnv({ CI: "true" }),
    onLine(line) {
      const text = stripVTControlCharacters(line).trimEnd().slice(0, KEPT_LINE_LENGTH);
      if (text === "") return;
      lines.push(text);
      if (lines.length > KEPT_LINES) lines.shift();
    },
  });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
  });
  const ended = await Promise.race([child.exited, late]);
  clearTimeout(timer);
  // Also after a normal end: the command can leave a process behind.
  await child.stop();
  if (ended !== "late" && ended.code === 0) return undefined;
  const how =
    ended === "late"
      ? `was stopped after ${Math.round(timeoutMs / 1000)} s`
      : (ended.error ?? `ended with ${ended.signal ?? `exit code ${ended.code}`}`);
  const output = lines.length === 0 ? "" : ` The end of its output:\n\n${lines.join("\n")}`;
  return `The install command \`${command}\` ${how}.${output}`;
}

/** What went wrong, for the node that works in the folder; null when nothing did. */
export async function prepareWorktree({
  repoPath,
  path,
  setup,
  timeoutMs = INSTALL_TIMEOUT_MS,
}: {
  readonly repoPath: string;
  readonly path: string;
  readonly setup: WorktreeSetup;
  readonly timeoutMs?: number;
}): Promise<string | null> {
  const copies = await Promise.all(
    setup.copyFiles.map((file) => copyOne({ repoPath, path, file })),
  );
  // After the copies: an install can need one, such as `.npmrc`.
  const installed =
    setup.install === null ? undefined : await install({ command: setup.install, path, timeoutMs });
  const problems = [...copies, installed].filter((problem) => problem !== undefined);
  return problems.length === 0 ? null : problems.join("\n");
}
