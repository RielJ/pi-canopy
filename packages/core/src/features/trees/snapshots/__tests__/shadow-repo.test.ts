import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createShadowRepo, type ShadowRepo } from "../shadow-repo";

let dir: string;
let repo: TempRepo;
let shadow: ShadowRepo;
beforeEach(async () => {
  dir = await tempDir("pi-canopy-shadow-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("a.txt", "one\n");
  await repo.write("gone.txt", "gone\n");
  await repo.write(".gitignore", "out/\n");
  repo.commit("first");
  shadow = createShadowRepo({ dataDir: join(dir, "data") });
});
afterEach(() => removeDir(dir));

const take = (ref = "refs/canopy/t/1-before") => shadow.snapshot({ folder: repo.path, ref });

async function inShadow(...args: string[]): Promise<string> {
  const [id] = await readdir(join(dir, "data", "snapshots"));
  return repo.git(`--git-dir=${join(dir, "data", "snapshots", id ?? "")}`, ...args);
}

const filesOf = async (tree: string): Promise<string[]> =>
  (await inShadow("ls-tree", "-r", "--name-only", tree)).trim().split("\n");

async function indexPath(): Promise<string> {
  const root = join(dir, "data", "snapshots");
  const names = await readdir(root, { recursive: true });
  return join(root, names.find((name) => /[/]index-[0-9a-f]+$/.test(name)) ?? "no index");
}

/** Every file under `.git` with its content. */
async function gitDirState(): Promise<Map<string, string>> {
  const root = join(repo.path, ".git");
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((e) => join(e.parentPath, e.name));
  const sums = files.toSorted().map(async (file): Promise<[string, string]> => {
    return [
      file,
      createHash("sha256")
        .update(await readFile(file))
        .digest("hex"),
    ];
  });
  return new Map(await Promise.all(sums));
}

describe("a snapshot", () => {
  it("holds a file that changed again since the last one, and leaves the folder alone", async () => {
    await repo.write("a.txt", "two\n");
    await repo.write("new.txt", "new\n");
    await take();
    await repo.write("a.txt", "three\n");
    await repo.write("new.txt", "newer\n");
    const { tree } = await take();
    expect(await inShadow("cat-file", "-p", `${tree}:a.txt`)).toBe("three\n");
    expect(await inShadow("cat-file", "-p", `${tree}:new.txt`)).toBe("newer\n");
    expect(await readFile(join(repo.path, "a.txt"), "utf8")).toBe("three\n");
  });

  it("holds edits, new files and deletions, and leaves the project's .git as it was", async () => {
    await repo.write("a.txt", "two\n");
    await repo.write("dir/new file.txt", "new\n");
    await rm(join(repo.path, "gone.txt"));
    const before = await gitDirState();
    const { tree, head } = await take();
    expect(await gitDirState()).toEqual(before);
    expect(head).toBe(repo.git("rev-parse", "HEAD").trim());
    expect(await filesOf(tree)).toEqual([".gitignore", "a.txt", "dir/new file.txt"]);
    expect(await inShadow("cat-file", "-p", `${tree}:a.txt`)).toBe("two\n");
    expect((await inShadow("rev-parse", "refs/canopy/t/1-before")).trim()).toBe(tree);
  });

  it("is the commit's own tree when nothing changed, and follows later changes", async () => {
    const clean = await take();
    expect(clean.tree).toBe(repo.git("rev-parse", "HEAD^{tree}").trim());
    await repo.write("b.txt", "b\n");
    const edited = await take("refs/canopy/t/1-after");
    expect(await filesOf(edited.tree)).toContain("b.txt");
    await rm(join(repo.path, "b.txt"));
    expect((await take("refs/canopy/t/2-before")).tree).toBe(clean.tree);
  });

  it("does not write its index again for a folder that did not change", async () => {
    const clean = await take();
    const index = await indexPath();
    const { mtimeMs } = await stat(index);
    expect(await take("refs/canopy/t/1-after")).toEqual(clean);
    expect((await stat(index)).mtimeMs).toBe(mtimeMs);
  });

  it("follows an unchanged folder to another commit and back", async () => {
    const first = await take();
    await repo.write("a.txt", "two\n");
    repo.commit("second");
    const second = await take();
    expect(second).toEqual({
      head: repo.git("rev-parse", "HEAD").trim(),
      tree: repo.git("rev-parse", "HEAD^{tree}").trim(),
    });
    repo.git("checkout", "--quiet", first.head);
    expect(await take()).toEqual(first);
  });

  it("is whole again after its unused index was deleted", async () => {
    const clean = await take();
    const index = await indexPath();
    await utimes(index, 0, 0);
    await shadow.deleteRefs(() => false);
    await expect(stat(index)).rejects.toThrow("ENOENT");
    await repo.write("b.txt", "b\n");
    const edited = await take();
    expect(await filesOf(edited.tree)).toEqual([".gitignore", "a.txt", "b.txt", "gone.txt"]);
    await rm(join(repo.path, "b.txt"));
    expect(await take()).toEqual(clean);
  });

  it("skips ignored files, dependency folders, secrets and large untracked files", async () => {
    await writeFile(join(repo.path, ".git", "info", "exclude"), "private.txt\n");
    await repo.write("out/x.js", "x");
    await repo.write("private.txt", "x");
    await repo.write("node_modules/p/index.js", "x");
    await repo.write("web/.env.local", "TOKEN=1");
    await repo.write("big.bin", "x".repeat(5 * 1024 * 1024 + 1));
    await repo.write("kept.txt", "x");
    const { tree } = await take();
    expect(await filesOf(tree)).toEqual([".gitignore", "a.txt", "gone.txt", "kept.txt"]);
  });

  it("does not take what the user staged in a secret file", async () => {
    await repo.write(".env", "TOKEN=1");
    repo.git("add", "-f", ".env");
    expect(await filesOf((await take()).tree)).not.toContain(".env");
  });

  it("can be taken of two worktrees at once", async () => {
    const other = join(dir, "other");
    repo.git("worktree", "add", "--quiet", "-b", "other", other);
    await writeFile(join(other, "a.txt"), "other\n");
    const [main, second] = await Promise.all([
      take(),
      shadow.snapshot({ folder: other, ref: "refs/canopy/u/1-before" }),
    ]);
    expect(await inShadow("cat-file", "-p", `${main.tree}:a.txt`)).toBe("one\n");
    expect(await inShadow("cat-file", "-p", `${second.tree}:a.txt`)).toBe("other\n");
    expect(await readdir(join(dir, "data", "snapshots"))).toHaveLength(1);
  });
});
