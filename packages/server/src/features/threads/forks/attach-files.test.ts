import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attachFiles, MAX_EXCERPT_BYTES, readExcerpt } from "./attach-files";

let dir: string;
let repoPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-attach-"));
  repoPath = join(dir, "repo");
  await mkdir(join(repoPath, ".pi"), { recursive: true });
  await mkdir(join(repoPath, ".git"), { recursive: true });
  await writeFile(join(repoPath, ".pi/v6.js"), "a\nb\nc\nd\ne\n");
  await writeFile(join(repoPath, ".git/config"), "[core]\n");
  await writeFile(join(dir, "secret.txt"), "secret\n");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = (attachment: { path: string; from?: number; to?: number }) =>
  readExcerpt({ repoPath, attachment });

describe("readExcerpt", () => {
  it("reads a line range, clamping `to` to the file's end", async () => {
    expect(await read({ path: ".pi/v6.js", from: 4, to: 99 })).toEqual({
      ok: true,
      value: { path: ".pi/v6.js", from: 4, to: 5, lines: 5, text: "d\ne" },
    });
    expect(await read({ path: join(repoPath, ".pi/v6.js") })).toMatchObject({
      ok: true,
      value: { path: ".pi/v6.js", from: 1, to: 5 },
    });
  });

  it("refuses paths outside the repository, through .. or a symlink, and .git", async () => {
    expect(await read({ path: "../secret.txt" })).toMatchObject({
      ok: false,
      message: '"../secret.txt" is outside the repository',
    });
    await symlink(join(dir, "secret.txt"), join(repoPath, "link.txt"));
    expect(await read({ path: "link.txt" })).toMatchObject({ ok: false });
    expect(await read({ path: ".git/config" })).toMatchObject({
      ok: false,
      message: '".git/config" is inside .git',
    });
    expect(await read({ path: "." })).toMatchObject({ ok: false });
  });

  it("refuses missing, binary and empty files, a start past the end, and an oversized range", async () => {
    await writeFile(join(repoPath, "bin"), Buffer.from([1, 0, 2]));
    await writeFile(join(repoPath, "empty"), "");
    await writeFile(join(repoPath, "big"), "x".repeat(MAX_EXCERPT_BYTES + 1));
    expect(await read({ path: "nope" })).toMatchObject({
      message: '"nope" does not exist in the repository',
    });
    expect(await read({ path: "bin" })).toMatchObject({ message: '"bin" is a binary file' });
    expect(await read({ path: "empty" })).toMatchObject({ message: '"empty" is empty' });
    expect(await read({ path: ".pi/v6.js", from: 6 })).toMatchObject({
      message: '".pi/v6.js" starts at line 6, but the file has 5 lines',
    });
    expect(await read({ path: "big" })).toMatchObject({
      message: expect.stringContaining("attach line ranges of at most"),
    });
  });
});

describe("attachFiles", () => {
  const node = (title: string, attach?: { path: string }[]) => ({
    title,
    brief: `${title} brief`,
    mode: "build" as const,
    ...(attach === undefined ? {} : { attach }),
  });

  it("appends the copies to the brief and drops attach; a node without it is unchanged", async () => {
    const result = await attachFiles({
      repoPath,
      threads: [node("A", [{ path: ".pi/v6.js" }]), node("B")],
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.threads[0]).not.toHaveProperty("attach");
    expect(result.threads[0]?.brief).toContain("A brief\n\n## Attached files: 1,");
    expect(result.threads[0]?.brief).toContain("### `.pi/v6.js`, all 5 lines");
    expect(result.threads[1]).toEqual(node("B"));
  });

  it("names the node and file on failure, and needs a repository only when something is attached", async () => {
    expect(
      await attachFiles({ repoPath, threads: [node("A"), node("Port", [{ path: "nope" }])] }),
    ).toEqual({ ok: false, message: '"Port": attach "nope" does not exist in the repository' });
    expect(await attachFiles({ repoPath: undefined, threads: [node("A")] })).toMatchObject({
      ok: true,
    });
    expect(
      await attachFiles({ repoPath: undefined, threads: [node("A", [{ path: "x" }])] }),
    ).toMatchObject({ ok: false });
  });

  it("caps the attached bytes per node", async () => {
    const chunk = "y".repeat(MAX_EXCERPT_BYTES - 10);
    for (const name of ["p1", "p2", "p3"]) await writeFile(join(repoPath, name), chunk);
    const result = await attachFiles({
      repoPath,
      threads: [node("Big", [{ path: "p1" }, { path: "p2" }, { path: "p3" }])],
    });
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining('"Big": attached files total'),
    });
  });
});
