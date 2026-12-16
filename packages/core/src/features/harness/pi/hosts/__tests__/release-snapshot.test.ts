import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pruneSnapshots, snapshotRelease, snapshotsDir } from "../release-snapshot";

function fakeRelease(root: string): string {
  const releaseDir = join(root, "releases", "1.10.0");
  mkdirSync(join(releaseDir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(releaseDir, "node_modules", "entry.js"), "export const v = 1;\n");
  symlinkSync("../entry.js", join(releaseDir, "node_modules", ".bin", "entry"));
  return releaseDir;
}

describe("snapshotRelease", () => {
  it("copies the release through a symlinked path, keeps inner symlinks, and reuses the copy", async () => {
    const root = mkdtempSync(join(tmpdir(), "canopy-snap-"));
    const real = fakeRelease(root);
    // `~/.pi` is a symlink into dotfiles on the user's machine.
    symlinkSync(join(root, "releases"), join(root, "linked"));
    const dataDir = join(root, "data");

    const snapshot = await snapshotRelease({
      dataDir,
      releaseDir: join(root, "linked", "1.10.0"),
      version: "1.10.0",
    });

    expect(snapshot).toBe(join(snapshotsDir(dataDir), "1.10.0"));
    expect(readFileSync(join(snapshot, "node_modules", "entry.js"), "utf8")).toContain("v = 1");
    const link = join(snapshot, "node_modules", ".bin", "entry");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe("../entry.js");

    writeFileSync(join(real, "node_modules", "entry.js"), "export const v = 2;\n");
    await snapshotRelease({ dataDir, releaseDir: real, version: "1.10.0" });
    expect(readFileSync(join(snapshot, "node_modules", "entry.js"), "utf8")).toContain("v = 1");
  });

  it("replaces an interrupted copy instead of trusting it", async () => {
    const root = mkdtempSync(join(tmpdir(), "canopy-snap-"));
    const releaseDir = fakeRelease(root);
    const dataDir = join(root, "data");
    const partial = join(snapshotsDir(dataDir), "1.10.0");
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, "half.js"), "");

    await snapshotRelease({ dataDir, releaseDir, version: "1.10.0" });

    expect(existsSync(join(partial, "half.js"))).toBe(false);
    expect(existsSync(join(partial, "node_modules", "entry.js"))).toBe(true);
  });
});

describe("pruneSnapshots", () => {
  it("deletes snapshots no host uses and keeps the rest", async () => {
    const root = mkdtempSync(join(tmpdir(), "canopy-snap-"));
    const releaseDir = fakeRelease(root);
    const dataDir = join(root, "data");
    const kept = await snapshotRelease({ dataDir, releaseDir, version: "1.10.0" });
    const old = await snapshotRelease({ dataDir, releaseDir, version: "1.9.1" });

    expect(pruneSnapshots(dataDir, new Set([kept]))).toEqual([old]);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(old)).toBe(false);
  });
});
