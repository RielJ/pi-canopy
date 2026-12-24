/**
 * `POST /projects/:id/locate`: points a project whose folder moved at its new place, with
 * everything that holds the old path: its trees, worktrees and shells. Sessions sleep first, so each
 * opens in the new folder with its next message.
 */
import type { Project } from "@pi-canopy/shared/projects/project";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { SettingsStore } from "@/features/settings/settings-store";
import type { ShellRecords } from "@/features/shells/shell-records";
import type { TreesParts } from "@/features/trees/feature";
import { commitOf } from "@/features/trees/worktrees/worktree-git";
import type { WorktreeRecords } from "@/features/trees/worktrees/worktree-records";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { conflict, projectFolder, refuseOverlap, repoInvalid } from "./add-project";
import { liveThreads } from "./live-work";
import { readRepoState } from "./project-repo";

type Deps = {
  readonly settings: SettingsStore;
  readonly trees: TreesParts;
  readonly worktrees: Pick<WorktreeRecords, "list" | "moveRepo">;
  readonly shells: Pick<ShellRecords, "moveFolder">;
  readonly registry: HarnessRegistry;
  readonly dataDir: string;
  readonly log: Pick<Logger, "warn">;
};

/** A session a process holds would go on in the old folder. */
async function sleepSessions({ trees, registry }: Deps, project: Project): Promise<void> {
  const { records, nodes } = trees;
  for (const { id, treeId, sessionId } of records.listThreads({
    projectId: project.id,
    archived: true,
  })) {
    const tree = records.getTree(treeId);
    if (tree === undefined || sessionId === null) continue;
    const harness = registry.get(tree.harness);
    if (!harness.ok || !(await harness.value.isHeld({ sessionId }))) continue;
    // One that outlived a restart sleeps only once this server has it.
    const session = await nodes.sessions.ensureSession(id);
    if (!session.ok || !(await nodes.sessions.sleep(id))) {
      throw conflict(`A session of ${project.name} is still open. Try again in a moment.`);
    }
  }
}

/** The commits the project's trees started from tell its repo from another one. */
async function isSameRepo(trees: TreesParts, project: Project, path: string): Promise<boolean> {
  const shas = new Set(
    trees.records.listTrees({ projectId: project.id }).map(({ repo }) => repo.baseSha),
  );
  if (shas.size === 0) return true;
  for (const sha of shas) if ((await commitOf(path, sha)) !== undefined) return true;
  return false;
}

export async function locateProject(
  deps: Deps,
  { project, path: wanted }: { readonly project: Project; readonly path: string },
): Promise<Project> {
  const { settings, trees, worktrees, shells, registry, dataDir, log } = deps;
  const { path } = await projectFolder({
    path: wanted,
    dataDir,
    baseBranch: project.baseBranch,
  });
  if (path === project.path) return project;
  if (!(await readRepoState(project.path)).pathMissing) {
    throw conflict(`${project.name} is still at ${project.path}.`);
  }
  if (!(await isSameRepo(trees, project, path))) {
    throw repoInvalid(`${path} is another repo: it has none of the commits ${project.name} used.`);
  }
  const { records } = trees;
  const live = await liveThreads({ records, registry, projectId: project.id });
  if (live.length > 0) {
    throw new ApiRouteError({
      status: 409,
      code: "project_busy",
      message: `${project.name} has live work. Stop it before you point it at another folder.`,
      liveThreads: live,
    });
  }
  await sleepSessions(deps, project);

  const moved = records.batch(() => {
    refuseOverlap({ settings, path, except: project.id });
    const removed = settings.projectAt(path);
    if (removed !== undefined && removed.id !== project.id) {
      throw conflict(
        `${path} was project ${removed.name}, which you removed. Add it back instead.`,
      );
    }
    for (const { id, repo } of records.listTrees({ projectId: project.id })) {
      if (repo.path === project.path) records.updateTree({ id, patch: { repoPath: path } });
    }
    worktrees.moveRepo({ from: project.path, to: path });
    shells.moveFolder({ from: project.path, to: path });
    return settings.updateProject({ id: project.id, patch: { path } });
  });
  if (moved === undefined) throw conflict(`${project.name} was removed.`);

  // The worktrees are in canopy's data folder and name the repo they came from. Nothing is lost
  // when this fails: the same command mends them later.
  const args = ["worktree", "repair"];
  const repaired = await runGit({ cwd: path, args });
  if (repaired.kind !== "ok") {
    log.warn({ path, reason: describeFailure(args, repaired) }, "worktrees were not repaired");
  }
  return moved;
}
