import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findPiCheckBin } from "@/features/checks/pi-check-bin";
import { createTestRepo } from "@/features/threads/testing";
import { getProjectCheckConfig, putProjectCheckConfig } from "./project-check-config";

let dir: string;
const detectedPiCheck = findPiCheckBin();
const REAL_PI_CHECK_BIN = detectedPiCheck.kind === "found" ? detectedPiCheck.bin : undefined;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "canopy-check-config-")));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("project pi-check config contract", () => {
  it("is unavailable without the shared runtime", async () => {
    expect(await getProjectCheckConfig({ repo: dir, bin: null })).toEqual({
      available: false,
      config: {},
      errors: [],
    });
  });

  it.runIf(REAL_PI_CHECK_BIN !== undefined)(
    "round-trips repo overrides through the real pi-check producer",
    async () => {
      const repo = await createTestRepo(join(dir, "repo"));
      const path = join(repo.path, ".pi", "checks.yaml");
      await mkdir(join(repo.path, ".pi"));
      await writeFile(path, "# project check policy\nreuse: true\n");
      const saved = await putProjectCheckConfig({
        repo: repo.path,
        bin: REAL_PI_CHECK_BIN,
        config: {
          reuse: false,
          neverReuse: ["pnpm test:e2e"],
          produces: ["dist/**"],
          keyEnv: ["CI"],
          extraKeyPaths: ["fixtures/config.json"],
        },
      });
      expect(saved).toEqual({
        available: true,
        config: {
          reuse: false,
          neverReuse: ["pnpm test:e2e"],
          produces: ["dist/**"],
          keyEnv: ["CI"],
          extraKeyPaths: ["fixtures/config.json"],
        },
        errors: [],
      });
      expect(await readFile(path, "utf8")).toMatch(/^# project check policy/);
    },
  );
});
