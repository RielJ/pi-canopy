/**
 * The caveman-milk mode the user runs in the pi CLI, read from its own config file
 * (`~/.config/caveman-milk-pi.json`, `{ "mode": "lite", "enabled": true }`), so a pi-canopy thread
 * gets the same prompt section (spec §6.9: config is read, not copied).
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CAVEMAN_MODES, type CavemanMode } from "@/features/context-economy/sections";

export function defaultCavemanConfigPath(home: string = homedir()): string {
  return join(home, ".config", "caveman-milk-pi.json");
}

const CavemanConfigSchema = z.object({
  mode: z.string().optional(),
  enabled: z.boolean().optional(),
});

/** `off` when the file is missing, unreadable, disabled, or has no valid mode. */
export async function loadCavemanMode(path: string): Promise<CavemanMode> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return "off";
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return "off";
  }
  const parsed = CavemanConfigSchema.safeParse(json);
  if (!parsed.success || parsed.data.enabled === false) return "off";
  const { mode } = parsed.data;
  return CAVEMAN_MODES.find((known) => known === mode) ?? "off";
}
