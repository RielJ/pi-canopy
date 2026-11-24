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
  it("reads the short commit of the checkout and dev outside production", async () => {
    const info = await readBuildInfo({ sourceDir: repo.path, env: {} });
    expect(info).toEqual({ commit: repo.git("rev-parse", "--short", "HEAD").trim(), env: "dev" });
  });

  it("is prod when NODE_ENV is production", async () => {
    const info = await readBuildInfo({ sourceDir: repo.path, env: { NODE_ENV: "production" } });
    expect(info.env).toBe("prod");
  });

  it("falls back to the package version outside a git checkout", async () => {
    const info = await readBuildInfo({ sourceDir: "/", env: {} });
    expect(info.commit).toBe(`v${version}`);
  });
});
