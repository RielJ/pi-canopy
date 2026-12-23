/** What a node's system prompt says about the profile and the skills it was proposed with. */
import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { StartAs } from "../records/run-settings";

/** The skill in the node's own worktree when it has it: a node reads the project folder only on ask. */
function pathFor({ path, cwd, repoPath }: { path: string; cwd: string; repoPath: string }): string {
  const inRepo = relative(repoPath, path);
  if (inRepo.startsWith("..") || isAbsolute(inRepo)) return path;
  const own = join(cwd, inRepo);
  return existsSync(own) ? own : path;
}

export function startAsTexts({
  startAs,
  cwd,
  repoPath,
}: {
  readonly startAs: StartAs | undefined;
  readonly cwd: string;
  readonly repoPath: string;
}): string[] {
  const { profile, skills = [] } = startAs ?? {};
  return [
    ...(profile === undefined
      ? []
      : [
          `You work as the user's "${profile.name}" agent. Where its instructions disagree with ` +
            `what is said above, follow what is said above.\n\n${profile.instructions}`,
        ]),
    ...(skills.length === 0
      ? []
      : [
          "Before you start, read these skills and follow them. Paths in a skill are relative to " +
            "its folder.\n" +
            skills
              .map(({ name, path }) => `- ${name}: ${pathFor({ path, cwd, repoPath })}`)
              .join("\n"),
        ]),
  ];
}
