import { readFile } from "node:fs/promises";
import { z } from "zod";

const ConfigSchema = z.looseObject({
  files: z.looseObject({ allowSecrets: z.boolean().optional() }).optional(),
});

/**
 * `config.json` `files.allowSecrets`: whether the file viewer opens secret files (F115). A missing
 * or invalid file means no.
 */
export async function readAllowSecrets(configJson: string): Promise<boolean> {
  try {
    const config = ConfigSchema.parse(JSON.parse(await readFile(configJson, "utf8")));
    return config.files?.allowSecrets ?? false;
  } catch {
    return false;
  }
}
