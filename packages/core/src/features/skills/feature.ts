/**
 * The skill and extension routes of a project's Settings: `listSkills`, `readSkillFile`,
 * `listExtensions` and `getProjectFit`. List it after the settings feature.
 *
 * Detection is injected: only `app/` may import a harness adapter, so `run-server.ts` passes the
 * pi adapter's. An extension's `level` is `unknown` until a session has loaded it: how much of it
 * works is only seen when its code runs.
 *
 * A mode or switch is the project's, else the global one, else the default (`skillMode`,
 * `isExtensionEnabled`). The feature also owns the last-seen store (F16): `forgetLastSeen` is for
 * the installs feature, which calls it after an uninstall.
 */
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";
import type { ExtensionView, ProjectFit } from "@pi-canopy/shared/installs/skills-extensions";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project } from "@pi-canopy/shared/projects/project";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { isExtensionEnabled } from "@pi-canopy/shared/settings/project-settings";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { DetectedExtension } from "@/features/harness/port/extensions";
import type { Detection } from "@/features/harness/port/skills";
import type { SettingsFeature } from "@/features/settings/feature";
import { applySwitches, type SkillSwitches, skillViews } from "./catalog";
import { createLastSeenStore, type ForgetSeenSkill } from "./last-seen";

/** What the skills feature reads from a harness, for one project (or none: global only). */
export type SkillDetection = {
  skills(input: { homeDir: string; projectPath: string }): Promise<Detection>;
  extensions(input: {
    homeDir: string;
    projectPath: string;
  }): Promise<readonly DetectedExtension[]>;
  /** Which of them do not clearly fit canopy. Slower than the lists: it reads every source. */
  fit(input: { homeDir: string; projectPath: string }): Promise<ProjectFit>;
};

export type SkillsFeature = ServerFeature & {
  /** Drops an uninstalled skill from the last-seen store, so it gets no missing row (FR-28). */
  forgetLastSeen(input: ForgetSeenSkill): Promise<void>;
};

/** True when `file` is `dir` or inside it, comparing paths that are already real. */
function isInside({ dir, file }: { dir: string; file: string }): boolean {
  const path = relative(dir, file);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

export function createSkillsFeature({
  settings: settingsFeature,
  detection,
  homeDir = homedir(),
}: {
  settings: Pick<SettingsFeature, "settings">;
  detection: SkillDetection;
  /** Default `os.homedir()`; tests use a temp folder. */
  homeDir?: string;
}): SkillsFeature {
  // Skills seen per project id, for FR-S7's missing rows. Kept in `<dataDir>/skills-last-seen.json`.
  const lastSeen = createLastSeenStore();
  return {
    name: "skills",
    forgetLastSeen: (input) => lastSeen.forget(input),
    async routes({ api, paths, log }) {
      await lastSeen.load(paths.dataDir);
      const settings = settingsFeature.settings();

      const liveProject = (id: ProjectId): Project => {
        const project = settings.getProject(id);
        if (project === undefined || project.removedAt !== undefined) {
          throw notFound("No such project");
        }
        return project;
      };

      /** The project's modes over the global ones. */
      const switchesOf = (project: Project): SkillSwitches => ({
        skills: {
          ...settings.globalSettings().skills,
          ...settings.projectSettings(project.id)?.skills,
        },
      });

      async function catalogOf(project: Project) {
        const detected = await detection.skills({ homeDir, projectPath: project.path });
        // A failed write loses only the Settings row of a skill deleted later.
        await lastSeen.record(project.id, detected.skills).catch((error: unknown) => {
          log.warn({ err: error }, "could not save the last-seen skills");
        });
        const switches = switchesOf(project);
        return { catalog: applySwitches(detected, switches), switches };
      }

      registerRoute<typeof contractRoutes.listSkills, ApiEnv>(
        api,
        contractRoutes.listSkills,
        async ({ params }) => {
          const project = liveProject(params.id);
          const { catalog, switches } = await catalogOf(project);
          return {
            skills: skillViews({ catalog, switches, lastSeen: lastSeen.get(project.id) }),
            duplicates: [...catalog.duplicates],
          };
        },
      );

      registerRoute<typeof contractRoutes.readSkillFile, ApiEnv>(
        api,
        contractRoutes.readSkillFile,
        async ({ params }) => {
          const project = liveProject(params.id);
          // Detection picks the file, so only a skill the project can load is ever read.
          const { catalog } = await catalogOf(project);
          const skill = catalog.skills.find(
            (s) => s.scope === params.scope && s.name === params.name,
          );
          if (skill === undefined) throw notFound("No such skill");
          // A `SKILL.md` that is a link must still end inside its skill's folder.
          const [file, dir] = await Promise.all([
            realpath(skill.path),
            realpath(skill.baseDir),
          ]).catch(() => [undefined, undefined]);
          if (file === undefined || dir === undefined || !isInside({ dir, file })) {
            throw notFound("No such skill");
          }
          const text = await readFile(file, "utf8").catch(() => undefined);
          if (text === undefined) throw notFound("No such skill");
          return { text };
        },
      );

      registerRoute<typeof contractRoutes.listExtensions, ApiEnv>(
        api,
        contractRoutes.listExtensions,
        async ({ params }) => {
          const project = liveProject(params.id);
          const global = settings.globalSettings();
          const projectSettings = settings.projectSettings(project.id);
          const detected = await detection.extensions({ homeDir, projectPath: project.path });
          const extensions = detected.map((found): ExtensionView => ({
            id: found.id,
            path: found.path,
            source: found.source,
            scope: found.scope,
            installedBy: found.installedBy,
            enabled: isExtensionEnabled({ name: found.id, global, project: projectSettings }),
            level: found.support?.level ?? "unknown",
            skipped: [...(found.support?.skipped ?? [])],
            ...(found.denied === undefined ? {} : { denied: found.denied }),
            ...(found.builtIn === undefined ? {} : { builtIn: found.builtIn }),
            ...(found.agentsWithout === undefined ? {} : { agentsWithout: found.agentsWithout }),
          }));
          return { extensions };
        },
      );

      registerRoute<typeof contractRoutes.getProjectFit, ApiEnv>(
        api,
        contractRoutes.getProjectFit,
        async ({ params }) => detection.fit({ homeDir, projectPath: liveProject(params.id).path }),
      );
    },
  };
}
