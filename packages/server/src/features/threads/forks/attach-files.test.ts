import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BriefAttachment } from "@pi-canopy/shared/threads/brief-attachments";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBlobStore, type BlobStore } from "@/features/context-economy/blob-store";
import { createRecallTool } from "@/features/context-economy/recall-tool";
import { openToolHarness, resultText } from "@/features/runs/tools/testing/tool-harness";
import { attachFiles, MAX_EXCERPT_BYTES, readExcerpt } from "./attach-files";

let dir: string;
let repoPath: string;
let blobs: BlobStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-attach-"));
  repoPath = join(dir, "repo");
  blobs = createBlobStore({ dataDir: join(dir, "data") });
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
  const node = (title: string, attach?: BriefAttachment[]) => ({
    title,
    brief: `${title} brief`,
    mode: "build" as const,
    ...(attach === undefined ? {} : { attach }),
  });

  it("stores the copies and puts one reference line each in the brief; a node without attach is unchanged", async () => {
    const result = await attachFiles({
      repoPath,
      blobs,
      threads: [
        node("A", [{ path: ".pi/v6.js", from: 2, to: 3, purpose: "the board logic" }]),
        node("B"),
      ],
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.threads[0]).not.toHaveProperty("attach");
    const brief = result.threads[0]?.brief ?? "";
    expect(brief).toContain("A brief\n\n## Attached files: 1,");
    expect(brief).toContain("- `.pi/v6.js`, lines 2-3 of 5: the board logic. REQUIRED: recall(");
    expect(result.threads[1]).toEqual(node("B"));
    const sha = /"id": "([0-9a-f]{64})"/.exec(brief)?.[1] ?? "";
    expect(await blobs.get(sha as Parameters<BlobStore["get"]>[0])).toBe("b\nc");
  });

  it("keeps the brief small however much is attached, and the node can recall every byte", async () => {
    const big = Array.from({ length: 1500 }, (_, i) => `line ${i + 1} ${"x".repeat(40)}`).join(
      "\n",
    );
    await writeFile(join(repoPath, "big.js"), big);
    const result = await attachFiles({
      repoPath,
      blobs,
      threads: [node("Port", [{ path: "big.js", purpose: "the whole prototype" }])],
    });
    if (!result.ok) throw new Error(result.message);
    const brief = result.threads[0]?.brief ?? "";
    expect(Buffer.byteLength(big)).toBeGreaterThan(70_000);
    expect(Buffer.byteLength(brief)).toBeLessThan(800);
    expect(brief).not.toContain("line 1000");

    const sha = /"id": "([0-9a-f]{64})"/.exec(brief)?.[1] ?? "";
    const tools = await openToolHarness({
      dir,
      tools: [createRecallTool({ blobs, commandTools: {} })],
    });
    try {
      const recalled = await tools.call("recall", { id: sha, offset: 1000, limit: 1 });
      expect(recalled.isError).toBe(false);
      expect(resultText(recalled)).toContain(`line 1000 ${"x".repeat(40)}`);
    } finally {
      await tools.close();
    }
  });

  it("names the node and file on failure, and needs a repository only when something is attached", async () => {
    expect(
      await attachFiles({
        repoPath,
        blobs,
        threads: [node("A"), node("Port", [{ path: "nope" }])],
      }),
    ).toEqual({ ok: false, message: '"Port": attach "nope" does not exist in the repository' });
    expect(
      await attachFiles({ repoPath: undefined, blobs: undefined, threads: [node("A")] }),
    ).toMatchObject({ ok: true });
    expect(
      await attachFiles({
        repoPath: undefined,
        blobs,
        threads: [node("A", [{ path: "x" }])],
      }),
    ).toMatchObject({ ok: false });
    expect(
      await attachFiles({
        repoPath,
        blobs: undefined,
        threads: [node("A", [{ path: ".pi/v6.js" }])],
      }),
    ).toMatchObject({ ok: false, message: expect.stringContaining("blob store") });
  });

  it("caps the attached bytes per node", async () => {
    const chunk = "y".repeat(MAX_EXCERPT_BYTES - 10);
    for (const name of ["p1", "p2", "p3"]) await writeFile(join(repoPath, name), chunk);
    const result = await attachFiles({
      repoPath,
      blobs,
      threads: [node("Big", [{ path: "p1" }, { path: "p2" }, { path: "p3" }])],
    });
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining('"Big": attached files total'),
    });
  });
});
