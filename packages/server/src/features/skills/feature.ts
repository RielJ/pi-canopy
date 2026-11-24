/**
 * Skills (loop factory §5.5): detection with pi's loader (`detect.ts`), switches and Settings rows
 * (`catalog.ts`), the per-run `skills` prompt section (`section.ts`) and the thread-skill renderers
 * (`thread-skills.ts`).
 *
 * The project registry is injected, not imported:
 * - `projectFor(rootId)`: the project a root belongs to. Unwired or `undefined`: the root's
 *   `repo.path` is the project path and no project switches apply.
 * - `projectById(projectId)`: for `GET /projects/:id/skills`. Unwired: every id is unknown (404).
 * - `switches(projectId)`: the effective switches (project over global). Unwired: none, all on.
 *
 * The runs feature installs {@link SkillsFeature.extension} after the context-economy extension.
 */
import { homedir } from "node:os";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type ListSkillsResponse } from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import {
  applySwitches,
  NO_SWITCHES,
  type SkillCatalog,
  type SkillSwitches,
  skillViews,
} from "./catalog";
import { type DetectedSkill, detectSkills, skillDirs } from "./detect";

type MaybePromise<T> = T | Promise<T>;

export type SkillsProject = { readonly id: string; readonly path: string };

export type SkillsFeatureOptions = {
  readonly projectFor?: (rootId: string) => MaybePromise<SkillsProject | undefined>;
  readonly projectById?: (projectId: string) => MaybePromise<SkillsProject | undefined>;
  readonly switches?: (projectId: string | undefined) => MaybePromise<SkillSwitches>;
  /** Default `os.homedir()`; tests use a temp directory. */
  readonly homeDir?: string;
};

export type SkillsFeature = ServerFeature & {
  /**
   * Every skill of a project, read from disk now, switches applied (`enabled`). `undefined`, or
   * an id the registry does not know: global skills and global switches only.
   */
  skillCatalog(projectId: string | undefined): Promise<SkillCatalog>;
};

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

export function createSkillsFeature(options: SkillsFeatureOptions = {}): SkillsFeature {
  const homeDir = options.homeDir ?? homedir();
  const switchesFor = async (projectId: string | undefined): Promise<SkillSwitches> =>
    (await options.switches?.(projectId)) ?? NO_SWITCHES;
  // Last detection per project (key "" for no project), for FR-S7's missing rows. In memory only.
  const lastSeen = new Map<string, Map<string, DetectedSkill>>();

  async function catalogAt(
    projectId: string | undefined,
    projectPath: string | undefined,
  ): Promise<SkillCatalog> {
    const detection = detectSkills(skillDirs({ homeDir, projectPath }));
    const seen = lastSeen.get(projectId ?? "") ?? new Map<string, DetectedSkill>();
    for (const skill of detection.skills) seen.set(skill.name, skill);
    lastSeen.set(projectId ?? "", seen);
    return applySwitches(detection, await switchesFor(projectId));
  }

  async function skillCatalog(projectId: string | undefined): Promise<SkillCatalog> {
    const project = projectId === undefined ? undefined : await options.projectById?.(projectId);
    return project === undefined
      ? catalogAt(undefined, undefined)
      : catalogAt(project.id, project.path);
  }

  return {
    name: "skills",
    skillCatalog,
    routes({ api }) {
      const route = apiRoutes.listSkills;
      api.get(
        route.path,
        zValidator("param", route.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const project = await options.projectById?.(id);
          if (project === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such project" });
          }
          const catalog = await catalogAt(project.id, project.path);
          const switches = await switchesFor(project.id);
          const skills = skillViews({
            catalog,
            switches,
            lastSeen: lastSeen.get(project.id) ?? new Map(),
          });
          return c.json({
            skills,
            duplicates: [...catalog.duplicates],
          } satisfies ListSkillsResponse);
        },
      );
    },
  };
}
