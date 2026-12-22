/**
 * The throwaway `HOME` of the scripted start (`main-faux.ts`): its pi agent dir gets the host's
 * scripted extension and model (`packages/host/src/features/testing/scripted-extension.ts`), so
 * real pi hosts answer from a script.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonObjectSchema } from "@pi-canopy/shared/json";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);

const real = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));

function isInside(parent: string, path: string): boolean {
  const rel = relative(real(parent), real(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Why the scripted start must not run with these folders, or undefined when it may. */
export function scriptedStartRefusal({
  home,
  accountHome,
  dataDir,
}: {
  home: string | undefined;
  /** The account's home directory, whatever `HOME` says. */
  accountHome: string;
  /** The data dir the server would use. */
  dataDir: string;
}): string | undefined {
  if (home === undefined || home === "" || real(home) === real(accountHome)) {
    return "set HOME to a throwaway directory; this entry must not touch your real ~/.pi or data dir";
  }
  if (isInside(join(accountHome, ".local", "share", "pi-canopy"), dataDir)) {
    return `PI_CANOPY_DATA_DIR is your real data dir (${dataDir}); point it at a throwaway directory`;
  }
  return undefined;
}

/** Installs the scripted extension and makes its model pi's default. Returns the agent dir. */
export function installScriptedPi(home: string): string {
  const agentDir = join(home, ".pi", "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  const settingsFile = join(agentDir, "settings.json");
  const settings = existsSync(settingsFile)
    ? JsonObjectSchema.parse(JSON.parse(readFileSync(settingsFile, "utf8")))
    : {};
  writeFileSync(
    settingsFile,
    `${JSON.stringify({ ...settings, defaultProvider: "scripted", defaultModel: "s1" })}\n`,
  );
  return agentDir;
}
