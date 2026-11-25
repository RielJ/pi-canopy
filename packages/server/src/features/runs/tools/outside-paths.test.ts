import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  expandOutsidePath,
  isOutsidePath,
  resolveOutsidePath,
  type OutsideAccess,
} from "./outside-paths";
import { removeDir, tempDir } from "./testing/temp-repo";

let root: string;
let home: string;
let repo: string;
let access: OutsideAccess;

/** Every deny-list entry, as a file the test creates under the temp home. */
const DENIED = [
  ".pi/agent/sessions/s1.jsonl",
  ".ssh/config",
  ".aws/credentials",
  ".gnupg/pubring.kbx",
  ".config/gh/hosts.yml",
  ".netrc",
  ".npmrc",
  ".docker/config.json",
  "project/.git/config",
  "project/.env",
  "project/.env.local",
  "project/server.pem",
  "project/server.key",
  "project/cert.p12",
  "project/cert.pfx",
  "project/id_ed25519",
  "canopy-config/config.json",
  "canopy-data/harness.sqlite",
  "auth/auth.json",
];

async function put(path: string, text = "x\n"): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

beforeAll(async () => {
  root = await tempDir("pi-canopy-outside-paths-");
  home = join(root, "home");
  repo = join(root, "repo");
  await mkdir(repo, { recursive: true });
  for (const path of DENIED) await put(join(home, path));
  await put(join(home, "project/README.md"), "hello\n");
  await put(join(home, "project/id_ed25519.pub"), "ssh-ed25519 AAAA\n");
  await symlink(join(home, ".ssh/config"), join(home, "project/innocent.txt"));
  await put(join(repo, "inside.txt"));
  access = {
    home,
    protectedPaths: [
      join(home, "canopy-config"),
      join(home, "canopy-data"),
      join(home, "auth/auth.json"),
    ],
    // Granting the whole home must not open a single deny-list entry.
    grants: [home, root],
  };
});

afterAll(async () => {
  await removeDir(root);
});

describe("isOutsidePath / expandOutsidePath", () => {
  it("recognizes / and ~/ forms only", () => {
    expect(isOutsidePath("/etc/hosts")).toBe(true);
    expect(isOutsidePath("~/x")).toBe(true);
    expect(isOutsidePath("~")).toBe(true);
    expect(isOutsidePath("~other/x")).toBe(false);
    expect(isOutsidePath("src/x")).toBe(false);
  });

  it("expands ~ against the given home", () => {
    expect(expandOutsidePath("~/a/../b", "/h")).toBe("/h/b");
    expect(expandOutsidePath("~", "/h")).toBe("/h");
  });
});

describe("resolveOutsidePath deny-list", () => {
  it.each(DENIED)("refuses ~/%s even under a grant", async (path) => {
    const result = await resolveOutsidePath({ raw: `~/${path}`, access, repoPath: repo });
    expect(result.kind).toBe("refused");
  });

  it.each(DENIED)("refuses the absolute form of %s", async (path) => {
    const result = await resolveOutsidePath({ raw: join(home, path), access, repoPath: repo });
    expect(result.kind).toBe("refused");
  });

  it("refuses a symlink that points into a denied folder", async () => {
    const result = await resolveOutsidePath({
      raw: "~/project/innocent.txt",
      access,
      repoPath: repo,
    });
    expect(result).toMatchObject({ kind: "refused" });
  });

  it("refuses the denied folder itself", async () => {
    const result = await resolveOutsidePath({ raw: "~/.ssh", access, repoPath: repo });
    expect(result.kind).toBe("refused");
  });

  it("allows an ordinary file and a public key under a grant", async () => {
    for (const raw of ["~/project/README.md", "~/project/id_ed25519.pub"]) {
      const result = await resolveOutsidePath({ raw, access, repoPath: repo });
      expect(result).toMatchObject({ kind: "allowed", isDirectory: false });
    }
  });
});

describe("resolveOutsidePath grants", () => {
  it("requests the parent folder of an ungranted file", async () => {
    const result = await resolveOutsidePath({
      raw: "~/project/README.md",
      access: { ...access, grants: [] },
      repoPath: repo,
    });
    expect(result).toMatchObject({ kind: "request", path: "~/project/README.md" });
    expect(result.kind === "request" && result.dir.endsWith("/home/project")).toBe(true);
  });

  it("requests the folder itself for an ungranted directory", async () => {
    const result = await resolveOutsidePath({
      raw: "~/project",
      access: { ...access, grants: [] },
      repoPath: repo,
    });
    expect(result.kind === "request" && result.dir.endsWith("/home/project")).toBe(true);
  });

  it("refuses an outside path into the repo checkout", async () => {
    const result = await resolveOutsidePath({
      raw: join(repo, "inside.txt"),
      access,
      repoPath: repo,
    });
    expect(result).toMatchObject({ kind: "refused" });
    expect(result.kind === "refused" && result.reason).toContain("repo-relative");
  });

  it("refuses a missing path", async () => {
    const result = await resolveOutsidePath({ raw: "~/nope.txt", access, repoPath: repo });
    expect(result).toMatchObject({ kind: "refused", reason: "~/nope.txt does not exist." });
  });
});
