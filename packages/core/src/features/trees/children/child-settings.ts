/**
 * What proposed children run with (SP-2 to SP-4): the profile, model and skills a call names, looked
 * up before anything is written. An unknown name is refused with the valid ones, for the model that
 * called to correct itself.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ModelOption } from "@pi-canopy/shared/settings/models";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { AgentProfile } from "@/features/harness/port/capabilities";
import type { HarnessModels } from "@/features/harness/port/harness";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { RunSettings, StartAs } from "../records/run-settings";
import type { ThreadRecords } from "../records/thread-records";
import type { ProposedChild } from "./child-args";
import type { Found } from "./subtree";

/** The skills a session in the project at `repoPath` can load. */
export type SkillsAt = (
  repoPath: string,
) => Promise<readonly { readonly name: string; readonly path: string }[]>;

/** Model names one refusal lists. */
const MAX_LISTED = 40;

function namesOf(names: readonly string[]): string {
  if (names.length === 0) return "There are none.";
  const more = names.length - MAX_LISTED;
  const listed = names.slice(0, MAX_LISTED).join(", ");
  return `Valid: ${listed}${more > 0 ? `, and ${more} more` : ""}.`;
}

/**
 * The model `text` names: `provider/id`, an id, or part of an id such as `sonnet`. Of several, the
 * default model's provider comes first, then the highest version.
 */
export function findModel(
  { models, defaultModel }: HarnessModels,
  text: string,
): ModelRef | undefined {
  const wanted = text.toLowerCase();
  const isPreferred = (model: ModelOption): number =>
    model.provider === defaultModel?.provider ? 0 : 1;
  const ranked = models.toSorted(
    (a, b) => isPreferred(a) - isPreferred(b) || b.id.localeCompare(a.id, "en", { numeric: true }),
  );
  const found =
    ranked.find(({ provider, id }) => `${provider}/${id}`.toLowerCase() === wanted) ??
    ranked.find(({ id }) => id.toLowerCase() === wanted) ??
    ranked.find(({ id }) => id.toLowerCase().includes(wanted));
  return found === undefined ? undefined : { provider: found.provider, id: found.id };
}

export interface ChildSettings {
  /** One entry per child, in order. */
  load(children: readonly ProposedChild[], proposer: ThreadId): Promise<Found<RunSettings[]>>;
  /** The profiles a child of this node can have; none for a harness without them. */
  profileNames(proposer: ThreadId): Promise<string[]>;
}

export function createChildSettings({
  records,
  registry,
  skillsAt,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  registry: Pick<HarnessRegistry, "get">;
  skillsAt: SkillsAt;
}): ChildSettings {
  return {
    async profileNames(proposer) {
      const treeId = records.getThread(proposer)?.treeId;
      const tree = treeId === undefined ? undefined : records.getTree(treeId);
      const harness = tree === undefined ? undefined : registry.get(tree.harness);
      if (harness?.ok !== true) return [];
      const { agentProfiles } = harness.value.capabilities;
      return agentProfiles.on ? (await agentProfiles.agentProfiles()).map(({ name }) => name) : [];
    },

    async load(children, proposer) {
      const thread = records.getThread(proposer);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      if (thread === undefined || tree === undefined) {
        return { ok: false, error: "This node has no record." };
      }
      // Every node inherits the head's settings live; another proposer's own are copied.
      const { model, thinkingLevel } = thread.parentId === null ? {} : thread.runSettings;
      const inherited: RunSettings = {
        ...(model === undefined ? {} : { model }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      };
      const harness = registry.get(tree.harness);
      if (!harness.ok) return { ok: false, error: `The ${tree.harness} harness is not available.` };
      const { agentProfiles } = harness.value.capabilities;

      const profiles = new Map<string, AgentProfile>();
      if (agentProfiles.on && children.some((child) => child.profile !== undefined)) {
        for (const each of await agentProfiles.agentProfiles()) profiles.set(each.name, each);
      }
      const wants: { child: ProposedChild; profile?: AgentProfile }[] = [];
      for (const child of children) {
        const profile = child.profile === undefined ? undefined : profiles.get(child.profile);
        if (child.profile !== undefined && profile === undefined) {
          return {
            ok: false,
            error: `"${child.title}": no profile "${child.profile}". ${namesOf([...profiles.keys()])}`,
          };
        }
        wants.push({ child, ...(profile === undefined ? {} : { profile }) });
      }

      const needsModels = wants.some(({ child, profile }) => child.model ?? profile?.model);
      const models = needsModels
        ? await harness.value.models({ folder: tree.repo.path })
        : undefined;
      if (models?.ok === false) {
        return { ok: false, error: `${models.error.reason} ${models.error.fixHint}` };
      }
      const needsSkills = wants.some(
        ({ child, profile }) => (child.skills ?? profile?.skills ?? []).length > 0,
      );
      const skills = new Map(
        needsSkills
          ? (await skillsAt(tree.repo.path)).map((skill) => [skill.name, skill.path])
          : [],
      );

      const settings: RunSettings[] = [];
      for (const { child, profile } of wants) {
        const from = (own: unknown) =>
          own === undefined && profile !== undefined ? ` (from profile "${profile.name}")` : "";
        const modelText = child.model ?? profile?.model;
        const picked =
          modelText === undefined || models === undefined
            ? undefined
            : findModel(models.value, modelText);
        if (modelText !== undefined && picked === undefined) {
          const valid = models?.value.models.map(({ provider, id }) => `${provider}/${id}`) ?? [];
          return {
            ok: false,
            error: `"${child.title}": no model "${modelText}"${from(child.model)}. ${namesOf(valid)}`,
          };
        }
        const names = [...new Set(child.skills ?? profile?.skills ?? [])];
        const unknown = names.filter((name) => !skills.has(name));
        if (unknown.length > 0) {
          return {
            ok: false,
            error:
              `"${child.title}": no skill "${unknown.join('", "')}"${from(child.skills)}. ` +
              namesOf([...skills.keys()]),
          };
        }
        const startAs: StartAs = {
          ...(profile === undefined
            ? {}
            : { profile: { name: profile.name, instructions: profile.instructions } }),
          ...(names.length === 0
            ? {}
            : { skills: names.map((name) => ({ name, path: skills.get(name) ?? "" })) }),
        };
        settings.push({
          ...inherited,
          ...(picked === undefined ? {} : { model: picked }),
          ...(profile?.thinkingLevel === undefined ? {} : { thinkingLevel: profile.thinkingLevel }),
          ...(Object.keys(startAs).length === 0 ? {} : { startAs }),
        });
      }
      return { ok: true, value: settings };
    },
  };
}
