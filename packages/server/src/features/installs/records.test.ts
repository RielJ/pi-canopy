import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listPackageRecords,
  PACKAGE_RECORDS_FILE,
  readSkillRecord,
  SKILL_RECORD_FILE,
  scopeDirs,
  setPackageRecord,
  unversionedSource,
  writeSkillRecord,
} from "./records";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-records-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("scopeDirs", () => {
  it("puts project installs under <project>/.pi and global ones under ~/.pi/agent", () => {
    expect(scopeDirs({ scope: "project", projectPath: "/p", homeDir: "/h" })).toEqual({
      piDir: "/p/.pi",
      skillsDir: "/p/.pi/skills",
    });
    expect(scopeDirs({ scope: "global", homeDir: "/h" })).toEqual({
      piDir: "/h/.pi/agent",
      skillsDir: "/h/.pi/agent/skills",
    });
  });

  it("refuses a project scope without a path", () => {
    expect(() => scopeDirs({ scope: "project" })).toThrow(/projectPath/);
  });
});

describe("skill records", () => {
  const record = {
    kind: "skill",
    source: "owner/repo",
    sourceName: "grill-me",
    commit: "abc123",
    scope: "project",
    installedAt: 1,
  } as const;

  it("round-trips through the skill folder", async () => {
    await writeSkillRecord(dir, record);
    expect(await readSkillRecord(dir)).toEqual(record);
    expect(await readdir(dir)).toEqual([SKILL_RECORD_FILE]);
  });

  it("treats a missing or broken record as not canopy's (FR-24)", async () => {
    expect(await readSkillRecord(dir)).toBeUndefined();
    await writeFile(join(dir, SKILL_RECORD_FILE), "{not json");
    expect(await readSkillRecord(dir)).toBeUndefined();
    await writeFile(join(dir, SKILL_RECORD_FILE), JSON.stringify({ kind: "skill" }));
    expect(await readSkillRecord(dir)).toBeUndefined();
  });
});

describe("package records", () => {
  const record = {
    source: "npm:pi-foo@1.2.3",
    version: "1.2.3",
    scriptsAllowed: false,
    installedAt: 1,
  };

  it("sets, lists and clears by unversioned source; the file goes when empty", async () => {
    await setPackageRecord({ piDir: dir, key: "npm:pi-foo", record });
    expect([...(await listPackageRecords(dir))]).toEqual([["npm:pi-foo", record]]);
    await setPackageRecord({ piDir: dir, key: "npm:pi-foo", record: undefined });
    expect((await listPackageRecords(dir)).size).toBe(0);
    expect(await readdir(dir)).toEqual([]);
  });

  it("creates the pi folder when needed and ignores a broken file", async () => {
    const piDir = join(dir, "nested", ".pi");
    await setPackageRecord({ piDir, key: "npm:pi-foo", record });
    expect((await listPackageRecords(piDir)).size).toBe(1);
    await mkdir(join(dir, "broken"));
    await writeFile(join(dir, "broken", PACKAGE_RECORDS_FILE), "[]");
    expect((await listPackageRecords(join(dir, "broken"))).size).toBe(0);
  });
});

describe("unversionedSource", () => {
  it.each([
    ["npm:pi-foo@1.2.3", "npm:pi-foo"],
    ["npm:pi-foo", "npm:pi-foo"],
    ["npm:@scope/pi-foo@1.2.3", "npm:@scope/pi-foo"],
    ["npm:@scope/pi-foo", "npm:@scope/pi-foo"],
    ["git:github.com/o/r@v1", "git:github.com/o/r@v1"],
  ])("%s → %s", (source, expected) => {
    expect(unversionedSource(source)).toBe(expected);
  });
});
