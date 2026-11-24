/** Test helper: write a `SKILL.md` under a skills directory. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writeSkill({
  dir,
  folder,
  name,
  description,
  body = "Do the thing.\n",
}: {
  dir: string;
  folder: string;
  name?: string | undefined;
  /** `undefined`: no `description` field (pi skips the skill). */
  description?: string | undefined;
  body?: string;
}): Promise<string> {
  const skillDir = join(dir, folder);
  await mkdir(skillDir, { recursive: true });
  const front = [
    ...(name === undefined ? [] : [`name: ${name}`]),
    ...(description === undefined ? [] : [`description: ${description}`]),
  ];
  const path = join(skillDir, "SKILL.md");
  await writeFile(path, `---\n${front.join("\n")}\n---\n\n${body}`);
  return path;
}
