/** `POST /projects`: checks the folder, then adds or restores its project in one transaction. */
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project } from "@pi-canopy/shared/projects/project";
import type { AddProjectRequest } from "@pi-canopy/shared/projects/project-requests";
import { z } from "zod";
import { ApiRouteError } from "@/app/errors";
import type { SetupRecords } from "@/features/project-setup/setup-records";
import type { SettingsStore } from "@/features/settings/settings-store";
import type { RequestReplays } from "@/features/trees/create/request-replays";
import { isInside } from "./fs-browse";
import { resolveBaseBranch } from "./project-repo";

const ROUTE = "addProject";
const ReplaySchema = z.object({ projectId: z.string().min(1) });

export const repoInvalid = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 400, code: "repo_invalid", message });
export const conflict = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 409, code: "conflict", message });

/** Folders canopy made for nodes are never projects. `path` is a realpath. */
async function isCanopyWorktree(path: string, dataDir: string): Promise<boolean> {
  const data = await realpath(dataDir).catch(() => resolve(dataDir));
  return (
    path.includes(`${sep}.pi${sep}git-worktrees${sep}`) ||
    isInside(path, join(data, "worktrees")) ||
    isInside(path, join(data, "scratch"))
  );
}

/** The folder's realpath and its base branch. Throws for one that cannot be a project's. */
export async function projectFolder({
  path: wanted,
  dataDir,
  baseBranch,
}: {
  path: string;
  dataDir: string;
  baseBranch?: string | undefined;
}): Promise<{ readonly path: string; readonly baseBranch: string }> {
  const path = await realpath(resolve(wanted)).catch(() => undefined);
  if (path === undefined) throw repoInvalid(`${wanted} does not exist`);
  if (await isCanopyWorktree(path, dataDir)) throw conflict(`${path} is a canopy worktree`);
  const branch = await resolveBaseBranch({ path, wanted: baseBranch });
  if (branch.kind === "invalid") throw repoInvalid(branch.message);
  return { path, baseBranch: branch.baseBranch };
}

export function refuseOverlap({
  settings,
  path,
  except,
}: {
  settings: Pick<SettingsStore, "listProjects">;
  path: string;
  except?: ProjectId;
}): void {
  for (const other of settings.listProjects()) {
    if (other.id === except) continue;
    if (other.path === path) throw conflict(`${path} is already project ${other.name}`);
    if (isInside(path, other.path) || isInside(other.path, path)) {
      throw conflict(`${path} overlaps project ${other.name}`);
    }
  }
}

export async function addProject({
  settings,
  setups,
  replays,
  dataDir,
  body,
  now,
}: {
  settings: SettingsStore;
  setups: Pick<SetupRecords, "start">;
  replays: RequestReplays;
  dataDir: string;
  body: AddProjectRequest;
  now: () => number;
}): Promise<Project> {
  const { requestId } = body;
  const earlier = (): Project | undefined => {
    const found = replays.find({ route: ROUTE, requestId, schema: ReplaySchema });
    return found === undefined ? undefined : settings.getProject(found.projectId);
  };
  const replayed = earlier();
  if (replayed !== undefined) return replayed;

  const { path, baseBranch } = await projectFolder({
    path: body.path,
    dataDir,
    baseBranch: body.baseBranch,
  });

  // Synchronous from here on, so two requests at once cannot both pass the checks.
  return settings.transaction(() => {
    const again = earlier();
    if (again !== undefined) return again;
    refuseOverlap({ settings, path });
    const at = now();
    const removed = settings.projectAt(path);
    const project =
      (removed === undefined
        ? undefined
        : settings.updateProject({ id: removed.id, patch: { removedAt: null, lastUsedAt: at } })) ??
      settings.insertProject({
        id: randomUUID(),
        path,
        name: body.name ?? (basename(path) || path),
        baseBranch,
        createdAt: at,
        lastUsedAt: at,
      });
    setups.start(project.id);
    replays.save({ route: ROUTE, requestId, response: { projectId: project.id } });
    return project;
  });
}
