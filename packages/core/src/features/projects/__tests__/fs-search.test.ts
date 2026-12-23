import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { searchFs } from "../fs-search";

let dir: string;
let home: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "canopy-fs-search-")));
  home = join(dir, "home");
  for (const folder of [
    "code/pi-canopy/.git",
    "code/pi-canopy/packages/canopy-inside",
    "code/canopy-notes",
    "code/node_modules/canopy-dep",
    "code/.canopy-hidden",
    "Documents/canopy-private",
    "code/Documents/canopy-letters",
  ]) {
    await mkdir(join(home, folder), { recursive: true });
  }
  await mkdir(join(dir, "outside", "canopy-outside"), { recursive: true });
  await symlink(join(dir, "outside"), join(home, "code", "linked"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const paths = async (text: string, roots = [home]) =>
  (await searchFs({ roots, text, home })).entries.map((entry) => entry.path);

it("finds folders at any level, repos first, and stays out of repos, links and private folders", async () => {
  const found = await paths("canopy");
  expect(found[0]).toBe(join(home, "code/pi-canopy"));
  expect(found.toSorted()).toEqual(
    ["code/Documents/canopy-letters", "code/canopy-notes", "code/pi-canopy"].map((path) =>
      join(home, path),
    ),
  );
});

it("matches skipped letters and paths, and nothing when the letters are not there", async () => {
  expect((await paths("picnpy"))[0]).toBe(join(home, "code/pi-canopy"));
  expect((await paths("code/pi"))[0]).toBe(join(home, "code/pi-canopy"));
  expect(await paths("zzz")).toEqual([]);
  expect(await paths("home")).toEqual([]);
});

it("searches a private folder that is itself a browse root, and lists a nested root once", async () => {
  expect(await paths("private", [join(home, "Documents")])).toEqual([
    join(home, "Documents/canopy-private"),
  ]);
  const twice = await paths("canopy-notes", [home, join(home, "code")]);
  expect(twice.filter((path) => path.endsWith("canopy-notes"))).toHaveLength(1);
});
