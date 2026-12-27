/** The port's guard as the policy `canopy-node` checks every tool call of a node against. */
import { join } from "node:path";
import type { ParamsIn, ServerToHost } from "@pi-canopy/host/protocol/messages";
import type { SessionGuard } from "../../port/harness";

type NodePolicy = NonNullable<ParamsIn<typeof ServerToHost, "session.open">["policy"]>;

/** For a run without a step limit. Sent, not left out: hosts from before 2026-12-28 fill in 30. */
const NO_TURN_LIMIT = Number.MAX_SAFE_INTEGER;

export function nodePolicy({
  guard,
  cwd,
  agentDir,
  homeDir,
  protectedPaths,
  runtimeDir,
}: {
  readonly guard: SessionGuard;
  /** The session's own folder, where pi looks for the project's skills. */
  readonly cwd: string;
  readonly agentDir: string;
  readonly homeDir: string;
  /** Canopy's own folders; pi's credentials are added here. */
  readonly protectedPaths: readonly string[];
  /** The pi releases hosts run from; pi's system prompt points the model at the docs in one. */
  readonly runtimeDir: string;
}): NodePolicy {
  return {
    root: guard.folder,
    maxTurns: guard.maxSteps ?? NO_TURN_LIMIT,
    writes: guard.writes,
    ...(guard.writeRefusal === undefined ? {} : { writeRefusal: guard.writeRefusal }),
    // Of the agent folder only the skills: the folder itself holds credentials.
    readable: [
      join(agentDir, "skills"),
      join(homeDir, ".agents", "skills"),
      join(cwd, ".agents", "skills"),
      join(cwd, ".pi", "skills"),
      runtimeDir,
    ],
    protected: [...protectedPaths, join(agentDir, "auth.json")],
    folders: {
      ...(guard.scratch === undefined ? {} : { scratch: guard.scratch }),
      ...(guard.shared === undefined ? {} : { shared: guard.shared }),
    },
    ...(guard.git === undefined
      ? {}
      : { git: { nodeBranch: guard.git.branch, baseBranch: guard.git.baseBranch } }),
  };
}
