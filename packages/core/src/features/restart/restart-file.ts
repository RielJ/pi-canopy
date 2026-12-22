/**
 * The watch-mode half of a restart. `tsx watch` keeps running when the server exits, whatever the
 * code, and waits for a file change, so exit code 75 alone never reaches `just server`. The recipe
 * therefore watches one extra file (`tsx watch --include <file>`) and names it in
 * `PI_CANOPY_RESTART_FILE`; the server writes that file just before it exits 75, and `tsx watch`
 * reruns it. Without watch mode (`just start`) the variable is unset and the recipe's loop on 75
 * does the relaunch.
 */
import { writeFileSync } from "node:fs";

export const RESTART_FILE_ENV = "PI_CANOPY_RESTART_FILE";

/**
 * Writes the current time to `PI_CANOPY_RESTART_FILE`, if set. Synchronous: it runs right before
 * `process.exit`. Returns the path written, or `undefined` when the variable is unset or empty.
 */
export function touchRestartFile(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = env[RESTART_FILE_ENV];
  if (path === undefined || path === "") return undefined;
  writeFileSync(path, `${Date.now()}\n`);
  return path;
}
