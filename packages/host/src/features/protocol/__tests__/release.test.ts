import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLED_PI_VERSION } from "../versions";
import { defaultAgentDir, releaseFromDir, resolveRelease, sdkEntry } from "../release";

/** An agent dir with `current-version` and, unless `sdkVersion` is null, an SDK in that release. */
function agentDir(current: string | null, sdkVersion: string | null = current) {
  const dir = mkdtempSync(join(tmpdir(), "canopy-release-"));
  if (current === null) return dir;
  mkdirSync(join(dir, "install"), { recursive: true });
  writeFileSync(join(dir, "install", "current-version"), `${current}\n`);
  if (sdkVersion !== null) {
    const releaseDir = join(dir, "install", "releases", current);
    const sdk = join(releaseDir, "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(join(sdk, "dist"), { recursive: true });
    writeFileSync(join(sdk, "package.json"), JSON.stringify({ version: sdkVersion }));
    writeFileSync(sdkEntry(releaseDir), "export {};\n");
  }
  return dir;
}

describe("resolveRelease", () => {
  it.each(["1.10.3", "1.12.0"])(
    "picks the installed release %s inside the tested range",
    (version) => {
      const dir = agentDir(version);
      const releaseDir = join(dir, "install", "releases", version);
      expect(resolveRelease(dir)).toEqual({
        source: "installed",
        version,
        releaseDir,
        entry: sdkEntry(releaseDir),
      });
    },
  );

  it("runs bundled for a release outside the tested range and says why", () => {
    expect(resolveRelease(agentDir("1.13.0"))).toEqual({
      source: "bundled",
      version: BUNDLED_PI_VERSION,
      reason: "untested",
      note: `pi 1.13.0 is untested by canopy (tested: >=1.10.0 <1.13.0); running bundled ${BUNDLED_PI_VERSION}.`,
    });
  });

  it("trusts the SDK's package.json over current-version", () => {
    expect(resolveRelease(agentDir("1.10.0", "1.9.1"))).toMatchObject({
      source: "bundled",
      reason: "untested",
    });
  });

  it("runs bundled when pi was never installed", () => {
    expect(resolveRelease(agentDir(null))).toMatchObject({
      source: "bundled",
      reason: "no-install",
    });
  });

  it("runs bundled when the selected release folder is gone", () => {
    expect(resolveRelease(agentDir("1.10.0", null))).toMatchObject({
      source: "bundled",
      reason: "release-missing",
    });
  });
});

describe("releaseFromDir", () => {
  it("loads the folder the server chose, whatever current-version says", () => {
    const releaseDir = join(agentDir("1.10.0"), "install", "releases", "1.10.0");
    expect(releaseFromDir(releaseDir)).toEqual({
      source: "installed",
      version: "1.10.0",
      releaseDir,
      entry: sdkEntry(releaseDir),
    });
  });

  it("runs bundled when the folder holds no SDK", () => {
    expect(releaseFromDir(mkdtempSync(join(tmpdir(), "canopy-empty-")))).toMatchObject({
      source: "bundled",
      reason: "release-missing",
    });
  });
});

describe("defaultAgentDir", () => {
  it("follows PI_CODING_AGENT_DIR, with ~ expanded, like pi does", () => {
    expect(defaultAgentDir({ PI_CODING_AGENT_DIR: "~/alt" })).toBe(join(homedir(), "alt"));
    expect(defaultAgentDir({ PI_CODING_AGENT_DIR: "/opt/pi" })).toBe("/opt/pi");
    expect(defaultAgentDir({})).toBe(join(homedir(), ".pi", "agent"));
  });
});
