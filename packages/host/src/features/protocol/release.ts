import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import semver from "semver";
import { z } from "zod";
import { BUNDLED_PI_VERSION, TESTED_PI_RANGE } from "./versions";

/** Where a host loads pi from. Settings shows `note` whenever the host runs the bundled SDK. */
export type ReleaseChoice =
  | { source: "installed"; version: string; releaseDir: string; entry: string }
  | { source: "bundled"; version: string; reason: BundledReason; note: string };

export type BundledReason =
  /** No `install/current-version`: pi was not installed by its installer (or not at all). */
  | "no-install"
  /** `current-version` names a release whose files are missing or unreadable. */
  | "release-missing"
  /** The installed release is outside `TESTED_PI_RANGE`. */
  | "untested"
  /** The server passed `--release bundled` (it resolved bundled for one of the reasons above). */
  | "chosen";

/** pi's own rule (`dist/config.js` `getAgentDir`): `PI_CODING_AGENT_DIR`, else `~/.pi/agent`. */
export function defaultAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.PI_CODING_AGENT_DIR;
  if (fromEnv) return fromEnv.startsWith("~/") ? join(homedir(), fromEnv.slice(2)) : fromEnv;
  return join(homedir(), ".pi", "agent");
}

const SDK_PATH = ["node_modules", "@earendil-works", "pi-coding-agent"] as const;

/** The SDK entry inside a release folder, or a canopy snapshot of one. */
export function sdkEntry(releaseDir: string): string {
  return join(releaseDir, ...SDK_PATH, "dist", "index.js");
}

const PackageVersion = z.object({ version: z.string() });

function readSdkVersion(releaseDir: string): string | undefined {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(join(releaseDir, ...SDK_PATH, "package.json"), "utf8"),
    );
    return PackageVersion.parse(raw).version;
  } catch {
    return undefined;
  }
}

function bundled(reason: BundledReason, note: string): ReleaseChoice {
  return { source: "bundled", version: BUNDLED_PI_VERSION, reason, note };
}

/**
 * The release in `releaseDir`, which the server picked and snapshotted (`--release <dir>`). Falls
 * back to the bundled SDK like `resolveRelease` when the folder holds no SDK.
 */
export function releaseFromDir(releaseDir: string): ReleaseChoice {
  const version = readSdkVersion(releaseDir);
  if (version === undefined || !existsSync(sdkEntry(releaseDir))) {
    return bundled(
      "release-missing",
      `${releaseDir} has no pi SDK; running bundled ${BUNDLED_PI_VERSION}.`,
    );
  }
  return { source: "installed", version, releaseDir, entry: sdkEntry(releaseDir) };
}

/**
 * Pick the pi release a new host loads: the user's installed one when it is in the tested range,
 * so `pi update` reaches canopy (R1); the bundled SDK otherwise. Never throws and never blocks.
 * The version comes from the SDK's own `package.json`, not from `current-version`, so a release
 * folder that does not hold what it claims is caught.
 */
export function resolveRelease(agentDir: string = defaultAgentDir()): ReleaseChoice {
  const installDir = join(agentDir, "install");
  let current: string;
  try {
    current = readFileSync(join(installDir, "current-version"), "utf8").trim();
  } catch {
    return bundled(
      "no-install",
      `No installed pi found in ${installDir}; running bundled ${BUNDLED_PI_VERSION}.`,
    );
  }
  const releaseDir = join(installDir, "releases", current);
  const version = readSdkVersion(releaseDir);
  if (version === undefined || !existsSync(sdkEntry(releaseDir))) {
    return bundled(
      "release-missing",
      `pi ${current} is selected but ${releaseDir} has no SDK; running bundled ${BUNDLED_PI_VERSION}.`,
    );
  }
  if (!semver.satisfies(version, TESTED_PI_RANGE)) {
    return bundled(
      "untested",
      `pi ${version} is untested by canopy (tested: ${TESTED_PI_RANGE}); running bundled ${BUNDLED_PI_VERSION}.`,
    );
  }
  return { source: "installed", version, releaseDir, entry: sdkEntry(releaseDir) };
}
