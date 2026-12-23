/**
 * Runs the EX-3 checks over everything the user has: each extension and skill of a project gets a
 * verdict and a one-line reason. Reads files only, never runs an extension (EX-7).
 */
import { readFile } from "node:fs/promises";
import { basename, sep } from "node:path";
import {
  type DenyEntry,
  packageName,
  REPLACED_DENY_LIST,
} from "@pi-canopy/host/protocol/deny-defaults";
import type { ProjectFit } from "@pi-canopy/shared/installs/skills-extensions";
import type { DetectedExtension } from "@/features/harness/port/extensions";
import type { DetectedSkill } from "@/features/harness/port/skills";
import { readPiPackages } from "../packages/packages";
import { denyReason } from "../switches/session-deny";
import { extensionFit, type Fit } from "./extension-fit";
import { skillFit } from "./skill-fit";
import { sourceFacts } from "./source-facts";
import { readSources } from "./source-files";

export type FitReport = {
  /** By extension id. */
  readonly extensions: ReadonlyMap<string, Fit>;
  /** By the skill's `SKILL.md` path: a project and a global skill can share a name. */
  readonly skills: ReadonlyMap<string, Fit>;
};

/** What the user is told: everything that does not clearly fit. */
export function fitView({ extensions, skills }: FitReport): ProjectFit {
  const view = (fits: ReadonlyMap<string, Fit>) =>
    Object.fromEntries(
      [...fits].flatMap(([key, fit]) =>
        fit.verdict === "fits" ? [] : [[key, { verdict: fit.verdict, reason: fit.reason }]],
      ),
    );
  return { extensions: view(extensions), skills: view(skills) };
}

/** `package:user:npm:pi-vim@1.0.0` → `pi-vim`, `global:peers` → `peers`. */
function displayName({ id, path }: DetectedExtension): string {
  const source = /^package:(?:user|project):(.+)$/s.exec(id)?.[1];
  return source === undefined ? basename(path) : packageName(source);
}

export async function checkFit({
  homeDir,
  projectPath,
  extensions,
  skills,
  canopyTools,
  deny,
}: {
  homeDir: string;
  projectPath: string;
  extensions: readonly DetectedExtension[];
  skills: readonly DetectedSkill[];
  /** Every tool canopy gives a session of any role. */
  canopyTools: ReadonlySet<string>;
  /** What the user's own session leaves out before any switch (EX-1). */
  deny: readonly Pick<DenyEntry, "name" | "reason">[];
}): Promise<FitReport> {
  // pi's own resolver says which files it would load; `skip` keeps it from installing anything.
  const { manager } = await readPiPackages({ homeDir, projectPath });
  const resolved = await manager.resolve(async () => "skip");
  const entryFiles = resolved.extensions.filter(({ enabled }) => enabled).map(({ path }) => path);

  const replaced = new Set(REPLACED_DENY_LIST.map(({ name }) => name));
  const missingTools = new Map<string, string>();
  const available = new Set(canopyTools);
  const checked = await Promise.all(
    extensions.map(async (extension) => {
      const { path } = extension;
      const entries = entryFiles.filter((file) => file === path || file.startsWith(path + sep));
      const facts = sourceFacts(await readSources(entries));
      const denied = denyReason({ extension, deny });
      return { extension, facts, fit: extensionFit({ denied, facts, canopyTools }) };
    }),
  );
  for (const { extension, facts, fit } of checked) {
    const name = displayName(extension);
    for (const tool of facts.tools.names) {
      // Canopy has its own way to do what a replaced extension did, so its skills still work.
      if (fit.verdict !== "off" || replaced.has(name)) available.add(tool);
      else missingTools.set(tool, name.replace(/\.[jt]s$/, ""));
    }
  }
  for (const tool of available) missingTools.delete(tool);

  const skillFits = await Promise.all(
    skills.map(async ({ path }): Promise<[string, Fit]> => {
      const text = await readFile(path, "utf8").catch(() => undefined);
      if (text === undefined) {
        return [path, { verdict: "unsure", reason: "Its file could not be read" }];
      }
      return [path, skillFit({ text, missingTools })];
    }),
  );
  return {
    extensions: new Map(checked.map(({ extension, fit }) => [extension.id, fit])),
    skills: new Map(skillFits),
  };
}
