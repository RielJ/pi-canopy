import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { version } from "@/app/version";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { readBuildInfo } from "./build-info";

let dir: string;
let repo: TempRepo;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-build-info-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hi\n");
  repo.commit("initial");
});

afterEach(async () => {
  await removeDir(dir);
});

describe("readBuildInfo", () => {
  it("reads the short commit of a dev checkout, with no release", async () => {
    const info = await readBuildInfo({
      sourceDir: repo.path,
      releaseFile: join(dir, "missing", "RELEASE"),
      env: {},
    });
    expect(info).toEqual({
      commit: repo.git("rev-parse", "--short", "HEAD").trim(),
      env: "dev",
      release: null,
    });
  });

  it("is prod when NODE_ENV is production", async () => {
    const info = await readBuildInfo({ sourceDir: repo.path, env: { NODE_ENV: "production" } });
    expect(info.env).toBe("prod");
  });

  it("falls back to the package version outside a git checkout", async () => {
    const info = await readBuildInfo({
      sourceDir: "/",
      releaseFile: join(dir, "missing", "RELEASE"),
      env: {},
    });
    expect(info.commit).toBe(`v${version}`);
  });

  it("reads sha and build time from the RELEASE file of a release dir", async () => {
    const releaseFile = join(dir, "RELEASE");
    const sha = "0f3131e8a2b4c6d8e0f1a2b3c4d5e6f708192a3b";
    await writeFile(releaseFile, `sha=${sha}\nref=main\nbuilt=2026-11-25T04:24:21Z\n`);
    // `/` has no .git, like a release dir.
    const info = await readBuildInfo({ sourceDir: "/", releaseFile, env: {} });
    expect(info).toEqual({
      commit: "0f3131e",
      env: "dev",
      release: { sha, builtAt: "2026-11-25T04:24:21Z" },
    });
  });

  it("ignores a RELEASE file without a valid built= line", async () => {
    const releaseFile = join(dir, "RELEASE");
    await writeFile(releaseFile, "sha=abc\nref=main\n");
    const info = await readBuildInfo({ sourceDir: repo.path, releaseFile, env: {} });
    expect(info.release).toBeNull();
  });
});
