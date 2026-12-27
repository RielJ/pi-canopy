import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { tempFolders } from "../temp-folders";

const base = realpathSync(mkdtempSync(join(tmpdir(), "canopy-temp-")));
const home = join(base, "users", "me");
mkdirSync(join(home, ".tmp"), { recursive: true });
symlinkSync(home, join(base, "link-to-home"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

it("lists each temp folder by its name and its real path", () => {
  const folders = tempFolders({ tmp: join(home, ".tmp"), home });
  expect(folders).toEqual(
    expect.arrayContaining([join(home, ".tmp"), "/tmp", realpathSync("/tmp"), "/var/tmp"]),
  );
});

it.each([
  ["the home folder", home],
  ["a folder above it", join(base, "users")],
  ["the root", "/"],
  ["a link to it", join(base, "link-to-home")],
  ["a relative path", "."],
  ["nothing", ""],
])("leaves out a TMPDIR that is %s", (_name, tmp) => {
  // Elsewhere, so that `/tmp` itself does not hold this home.
  const only = tempFolders({ tmp: "/tmp", home });
  expect(tempFolders({ tmp, home })).toEqual(only);
});

it("uses the system's temp folder when TMPDIR is not set", () => {
  vi.stubEnv("TMPDIR", undefined);
  try {
    const folders = tempFolders();
    expect(folders).toContain("/tmp");
    expect(folders).not.toContain(homedir());
    expect(folders).not.toContain("/");
  } finally {
    vi.unstubAllEnvs();
  }
});
