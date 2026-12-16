/**
 * The skills each project was last seen with (loop factory FR-S7, F16), kept across restarts so a
 * skill deleted while the server is down still shows as a missing row in Settings.
 *
 * One JSON file, `<dataDir>/skills-last-seen.json`: `{ [projectKey]: { [name]: SeenSkill } }`. The
 * key is the project id, else the project path, else `""` (global only). The file is read once when
 * the server opens and rewritten (atomically, `write-file-atomic`) when a detection adds or changes
 * a skill. A missing or unreadable file starts empty.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SkillScopeSchema } from "@pi-canopy/shared/installs/skills-extensions";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";

const SeenSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  scope: SkillScopeSchema,
});

/** What a missing row keeps of a skill: its last known description, path and scope. */
export type SeenSkill = z.infer<typeof SeenSkillSchema>;

const LastSeenFileSchema = z.record(z.string(), z.record(z.string(), SeenSkillSchema));

const LAST_SEEN_FILE = "skills-last-seen.json";

export type LastSeenStore = {
  /** Reads the file; call once before the first `record`. Later calls do nothing. */
  load(dataDir: string): Promise<void>;
  /** The skills seen for `key`, by name. */
  get(key: string): ReadonlyMap<string, SeenSkill>;
  /** Adds `skills` to `key`'s list; writes the file when anything changed and the store is loaded. */
  record(key: string, skills: readonly SeenSkill[]): Promise<void>;
  /**
   * Drops an uninstalled skill (install spec FR-28). A project skill leaves only `projectId`'s
   * list; a global skill leaves every list, since each project records the global skills it sees.
   */
  forget(input: ForgetSeenSkill): Promise<void>;
};

export type ForgetSeenSkill =
  | { readonly scope: "project"; readonly projectId: string; readonly name: string }
  | { readonly scope: "global"; readonly name: string };

function sameSkill(a: SeenSkill, b: SeenSkill): boolean {
  return (
    a.name === b.name && a.description === b.description && a.path === b.path && a.scope === b.scope
  );
}

async function readLastSeen(file: string): Promise<Map<string, Map<string, SeenSkill>>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return new Map();
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return new Map();
  }
  const parsed = LastSeenFileSchema.safeParse(json);
  if (!parsed.success) return new Map();
  return new Map(
    Object.entries(parsed.data).map(([key, skills]) => [key, new Map(Object.entries(skills))]),
  );
}

/** In memory until `load`; a store never loaded (tests without a data dir) never writes. */
export function createLastSeenStore(): LastSeenStore {
  const seen = new Map<string, Map<string, SeenSkill>>();
  let file: string | undefined;
  let loading: Promise<void> | undefined;
  // A `record` before `load` changed something the file does not have yet.
  let dirty = false;

  async function write(): Promise<void> {
    if (file === undefined) return;
    const json = Object.fromEntries(
      [...seen].map(([key, skills]) => [key, Object.fromEntries(skills)]),
    );
    await writeFileAtomic(file, `${JSON.stringify(json, null, 2)}\n`, { encoding: "utf8" });
  }

  return {
    load(dataDir) {
      loading ??= (async () => {
        const target = join(dataDir, LAST_SEEN_FILE);
        const stored = await readLastSeen(target);
        // Detections made before the load win over the file's older entries.
        for (const [key, skills] of stored) {
          const current = seen.get(key) ?? new Map<string, SeenSkill>();
          for (const [name, skill] of skills) if (!current.has(name)) current.set(name, skill);
          seen.set(key, current);
        }
        file = target;
        if (dirty) await write();
      })();
      return loading;
    },
    get(key) {
      return seen.get(key) ?? new Map();
    },
    async record(key, skills) {
      const current = seen.get(key) ?? new Map<string, SeenSkill>();
      seen.set(key, current);
      let changed = false;
      for (const skill of skills) {
        const known = current.get(skill.name);
        if (known !== undefined && sameSkill(known, skill)) continue;
        current.set(skill.name, {
          name: skill.name,
          description: skill.description,
          path: skill.path,
          scope: skill.scope,
        });
        changed = true;
      }
      if (!changed) return;
      if (file === undefined) dirty = true;
      else await write();
    },
    async forget(input) {
      const keys = input.scope === "project" ? [input.projectId] : [...seen.keys()];
      let changed = false;
      for (const key of keys) {
        const skills = seen.get(key);
        if (skills?.get(input.name)?.scope !== input.scope) continue;
        skills.delete(input.name);
        changed = true;
      }
      if (!changed) return;
      if (file === undefined) dirty = true;
      else await write();
    },
  };
}
