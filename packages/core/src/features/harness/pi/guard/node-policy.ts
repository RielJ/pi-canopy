/** The port's guard as the policy `canopy-node` checks every tool call of a node against. */
import { join } from "node:path";
import type { ParamsIn, ServerToHost } from "@pi-canopy/host/protocol/messages";
import type { SessionGuard } from "../../port/harness";

type NodePolicy = NonNullable<ParamsIn<typeof ServerToHost, "session.open">["policy"]>;

export function nodePolicy({
  guard,
  cwd,
  agentDir,
  homeDir,
  protectedPaths,
}: {
  readonly guard: SessionGuard;
  /** The session's own folder, where pi looks for the project's skills. */
  readonly cwd: string;
  readonly agentDir: string;
  readonly homeDir: string;
  /** Canopy's own folders; pi's credentials are added here. */
  readonly protectedPaths: readonly string[];
}): NodePolicy {
  return {
    root: guard.folder,
    writes: guard.writes,
    // Only the skill folders: the agent folder itself holds credentials.
    readable: [
      join(agentDir, "skills"),
      join(homeDir, ".agents", "skills"),
      join(cwd, ".agents", "skills"),
      join(cwd, ".pi", "skills"),
    ],
    protected: [...protectedPaths, join(agentDir, "auth.json")],
    ...(guard.git === undefined
      ? {}
      : { git: { nodeBranch: guard.git.branch, baseBranch: guard.git.baseBranch } }),
  };
}
