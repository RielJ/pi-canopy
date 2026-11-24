import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { RESTART_FILE_ENV, touchRestartFile } from "./restart-file";

let dir: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-restart-file-");
});

afterEach(async () => {
  await removeDir(dir);
});

describe("touchRestartFile", () => {
  it("writes the file named in PI_CANOPY_RESTART_FILE", async () => {
    const path = join(dir, "restart");
    expect(touchRestartFile({ [RESTART_FILE_ENV]: path })).toBe(path);
    expect(await readFile(path, "utf8")).toMatch(/^\d+\n$/);
  });

  it("does nothing when the variable is unset or empty", () => {
    expect(touchRestartFile({})).toBeUndefined();
    expect(touchRestartFile({ [RESTART_FILE_ENV]: "" })).toBeUndefined();
  });
});
