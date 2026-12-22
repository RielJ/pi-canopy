/** Finds the shared `pi-check` executable. */
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * `PI_CHECK_BIN` (a path or a command name; `off` disables checks), else pi's managed copy, else
 * `~/.local/bin`, else `PATH`. `undefined` when there is none.
 */
export function findPiCheckBin({
  env = process.env,
  home = homedir(),
}: {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
} = {}): string | undefined {
  const onPath = (command: string): string[] =>
    (env["PATH"] ?? "")
      .split(delimiter)
      .filter((folder) => folder !== "")
      .map((folder) => join(folder, command));
  const configured = env["PI_CHECK_BIN"]?.trim() ?? "";
  if (configured.toLowerCase() === "off") return undefined;

  const candidates: string[] = [];
  if (configured.startsWith("~/")) candidates.push(join(home, configured.slice(2)));
  else if (isAbsolute(configured) || configured.includes("/")) candidates.push(resolve(configured));
  else if (configured !== "") candidates.push(...onPath(configured));
  candidates.push(
    join(home, ".pi", "agent", "bin", "pi-check"),
    join(home, ".local", "bin", "pi-check"),
    ...onPath("pi-check"),
  );
  return candidates.find(isExecutable);
}
