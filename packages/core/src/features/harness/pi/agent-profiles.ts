/** The user's agent definitions (`<agentDir>/agents/*.md`), as pi's subagent extensions read them. */
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { AgentProfile } from "../port/capabilities";

const Text = z.string().trim().min(1).optional().catch(undefined);

const DefinitionSchema = z.object({
  name: Text,
  description: Text,
  model: Text,
  thinking: Text,
  /** A list, or names between commas. */
  skills: z
    .union([z.array(z.string()), z.string().transform((names) => names.split(","))])
    .catch([])
    .transform((names) => names.map((name) => name.trim()).filter((name) => name !== "")),
});

/** By name. A file that cannot be read or has no text is left out; the first of two names wins. */
export async function readAgentProfiles(agentDir: string): Promise<AgentProfile[]> {
  const dir = join(agentDir, "agents");
  const files = (await readdir(dir).catch(() => [])).filter((file) => file.endsWith(".md"));
  const byName = new Map<string, AgentProfile>();
  for (const file of files.toSorted()) {
    const profile = await readProfile(join(dir, file)).catch(() => undefined);
    if (profile !== undefined && !byName.has(profile.name)) byName.set(profile.name, profile);
  }
  return [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * The extensions that run these files read plain `key: value` lines, so a value YAML refuses (an
 * unquoted `: `) works there. Such a file is read their way.
 */
function split(text: string): { readonly frontmatter: unknown; readonly body: string } {
  try {
    return parseFrontmatter(text);
  } catch {
    const [, head = "", body = ""] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text) ?? [];
    const fields = head.split(/\r?\n/).flatMap((line) => {
      const [, key, value] = /^([\w-]+):\s*(.*)$/.exec(line) ?? [];
      return key === undefined || value === undefined ? [] : [[key, value] as const];
    });
    return { frontmatter: Object.fromEntries(fields), body };
  }
}

async function readProfile(path: string): Promise<AgentProfile | undefined> {
  const { frontmatter, body } = split(await readFile(path, "utf8"));
  const { name, description, model, thinking, skills } = DefinitionSchema.parse(frontmatter);
  const instructions = body.trim();
  if (instructions === "") return undefined;
  return {
    name: name ?? basename(path, ".md"),
    description: description ?? "",
    instructions,
    ...(model === undefined ? {} : { model }),
    ...(thinking === undefined ? {} : { thinkingLevel: thinking }),
    skills,
  };
}
