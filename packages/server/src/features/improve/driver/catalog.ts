/**
 * What a driver may hand to plan nodes (FR-I3, FR-I4): the skills and extensions enabled for its
 * project. Pure: callers read the skills catalog, extension detection and project settings.
 */
import type { PlanBranch } from "@pi-canopy/shared/threads/plan";
import type { DetectedExtension } from "@/features/extensions/detect";
import type { Project } from "@pi-canopy/shared/projects/project";
import type { EffectiveSettings } from "@/features/projects/project-service";
import type { CatalogSkill } from "@/features/skills/catalog";

export type DriverCatalog = {
  readonly skills: readonly { readonly name: string; readonly description: string }[];
  /** `id` is what nodes name; `description` is detection's, when the extension has one. */
  readonly extensions: readonly { readonly id: string; readonly description?: string }[];
};

/** The enabled subset of a project's detected skills and extensions. */
export function driverCatalog({
  skills,
  extensions,
  settings,
}: {
  skills: readonly Pick<CatalogSkill, "name" | "description" | "enabled">[];
  extensions: readonly Pick<DetectedExtension, "id" | "description">[];
  settings: Pick<EffectiveSettings, "isSkillEnabled" | "isExtensionEnabled">;
}): DriverCatalog {
  return {
    skills: skills
      .filter((skill) => skill.enabled && settings.isSkillEnabled(skill.name))
      .map(({ name, description }) => ({ name, description })),
    extensions: extensions
      .filter((extension) => settings.isExtensionEnabled(extension.id))
      .map(({ id, description }) => ({
        id,
        ...(description === undefined ? {} : { description }),
      })),
  };
}

/**
 * A project's enabled skills and extensions for the driver, read now; an unknown project has none.
 * Its readers are injected: the composition root wires the projects service, the skills catalog
 * and extension detection.
 */
export async function readDriverCatalog({
  projects,
  skillCatalog,
  detectExtensions,
  projectId,
}: {
  projects: {
    get(id: string): Pick<Project, "path"> | undefined;
    settings(
      id: string,
    ): Promise<Pick<EffectiveSettings, "isSkillEnabled" | "isExtensionEnabled"> | undefined>;
  };
  skillCatalog: (projectId: string) => Promise<{
    readonly skills: readonly Pick<CatalogSkill, "name" | "description" | "enabled">[];
  }>;
  detectExtensions: (
    projectPath: string,
  ) => Promise<readonly Pick<DetectedExtension, "id" | "description">[]>;
  projectId: string;
}): Promise<DriverCatalog> {
  const project = projects.get(projectId);
  const settings = await projects.settings(projectId);
  if (project === undefined || settings === undefined) return { skills: [], extensions: [] };
  const [catalog, detected] = await Promise.all([
    skillCatalog(projectId),
    detectExtensions(project.path),
  ]);
  return driverCatalog({ skills: catalog.skills, extensions: detected, settings });
}

/**
 * FR-I4: the first node naming a skill or extension outside `catalog`, or a `thread` parent that
 * is not a live thread of the feature root. Returns the message naming that node, or null.
 */
export function checkDriverPlan({
  branches,
  catalog,
  featureThreads,
}: {
  branches: readonly PlanBranch[];
  catalog: DriverCatalog;
  /** Thread ids a plan may name. A driver's plan launches its own new tree, so it names none. */
  featureThreads: ReadonlySet<string>;
}): string | null {
  const skills = new Set(catalog.skills.map((skill) => skill.name));
  const extensions = new Set(catalog.extensions.map((extension) => extension.id));
  for (const branch of branches) {
    const at = `"${branch.title}"`;
    const skill = branch.skills?.find((name) => !skills.has(name));
    if (skill !== undefined) {
      return `${at}: skill "${skill}" is not enabled for this project`;
    }
    const extension = branch.extensions?.find((id) => !extensions.has(id));
    if (extension !== undefined) {
      return `${at}: extension "${extension}" is not enabled for this project`;
    }
    const parent = branch.parent;
    if (parent?.kind === "thread" && !featureThreads.has(parent.threadId)) {
      return `${at}: parent "${parent.threadId}" is a thread id. A plan launches its own tree: name a key from this plan, and use after: [<plan id>] to wait for another tree`;
    }
    const dep = branch.dependsOn.find(
      (d) => d.kind === "thread" && !featureThreads.has(d.threadId),
    );
    if (dep?.kind === "thread") {
      return `${at}: dependency "${dep.threadId}" is a thread id. A plan launches its own tree: name a key from this plan, and use after: [<plan id>] to wait for another tree`;
    }
  }
  return null;
}
