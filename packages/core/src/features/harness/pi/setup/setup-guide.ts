/**
 * What the setup agent may propose on pi's Skills step (PS-2a). Extensions stay the user's own
 * pick: one runs code with their rights, so the agent can only name it in its reply.
 */
import type { SkillSearchResult } from "@pi-canopy/shared/installs/install";
import {
  DEFAULT_SKILL_MODE,
  type SkillModes,
  SkillModeSchema,
} from "@pi-canopy/shared/settings/project-settings";
import { z } from "zod";
import type { HarnessSetupGuide } from "../../port/capabilities";
import { canopyTool } from "../../port/canopy-tool";
import { err, ok } from "../../port/result";
import { CatalogError } from "../installs/catalogs/upstream";
import { InstallError } from "../installs/installer";
import { parseInstallSource } from "../installs/sources";

const SKILL_FIELD = "skill:";
/** Enough for the agent to pick from; the catalog answers with up to 100. */
const MAX_HITS = 15;

const TEXT = `Step pi:skills has these fields:
- "add": installs a skill into this project. \`to\` is its source, such as owner/repo/skill. Search with search_skills first and use a hit's source. Propose only skills that match what the project uses, and none it already has.
- "skill:<name>": when an installed skill loads. \`to\` is auto (the agent loads it when a task matches), manual (only when the user picks it) or off.
Step pi:extensions: you cannot propose a change there. Name the extension in your reply and say why; the user adds it.`;

export type SearchSkills = (q: string) => Promise<readonly SkillSearchResult[]>;

function isSource(text: string): boolean {
  try {
    parseInstallSource(text);
    return true;
  } catch (error) {
    if (error instanceof InstallError) return false;
    throw error;
  }
}

export function piSetupGuide({
  modes,
  searchSkills,
}: {
  /** The skill modes that apply in the project now. */
  readonly modes: () => Readonly<SkillModes>;
  readonly searchSkills: SearchSkills;
}): HarnessSetupGuide {
  return {
    text: TEXT,
    tools: [
      canopyTool({
        name: "search_skills",
        description: "Searches the public skill catalog. Answers with each skill's source.",
        args: z.object({ query: z.string().trim().min(2).max(100) }),
        async execute({ query }) {
          try {
            const hits = (await searchSkills(query)).slice(0, MAX_HITS);
            if (hits.length === 0) return { kind: "ok", text: "No skill matches." };
            const lines = hits.map((hit) => `${hit.id} (${hit.installs} installs)`);
            return { kind: "ok", text: lines.join("\n") };
          } catch (error) {
            if (!(error instanceof CatalogError)) throw error;
            return { kind: "error", text: error.message };
          }
        },
      }),
    ],
    check({ step, field, to }) {
      if (step !== "pi:skills") return err(`You cannot propose changes on ${step}.`);
      if (field === "add") {
        return isSource(to)
          ? ok({ title: "Add a skill", from: "", isList: true })
          : err(`${to} is not a source such as owner/repo/skill.`);
      }
      const name = field.startsWith(SKILL_FIELD) ? field.slice(SKILL_FIELD.length) : "";
      if (name === "") return err('Use the field "add" or "skill:<name>".');
      if (!SkillModeSchema.safeParse(to).success) return err("Use auto, manual or off.");
      return ok({ title: name, from: modes()[name] ?? DEFAULT_SKILL_MODE, isList: false });
    },
  };
}
