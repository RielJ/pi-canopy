import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBlobStore, isBlobSha } from "./blob-store";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pi-canopy-blobs-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("blob store", () => {
  it("stores zstd under the sha256 of the raw text and reads it back", async () => {
    const blobs = createBlobStore({ dataDir });
    const raw = "line one\nline two ✓\n".repeat(200);
    const sha = await blobs.put(raw);
    expect(sha).toBe(createHash("sha256").update(raw, "utf8").digest("hex"));
    const stored = await readFile(join(dataDir, "blobs", sha));
    expect(stored.length).toBeLessThan(Buffer.byteLength(raw));
    expect(zstdDecompressSync(stored).toString("utf8")).toBe(raw);
    expect(await blobs.get(sha)).toBe(raw);
  });

  it("is write-once: a second put of the same text leaves the file alone", async () => {
    const blobs = createBlobStore({ dataDir });
    const sha = await blobs.put("same text");
    const path = join(dataDir, "blobs", sha);
    const before = await stat(path);
    expect(await blobs.put("same text")).toBe(sha);
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
  });

  it("returns undefined for an unknown sha and throws on a blob whose content does not match its name", async () => {
    const blobs = createBlobStore({ dataDir });
    const missing = "0".repeat(64);
    if (!isBlobSha(missing)) throw new Error("fixture is not a sha");
    expect(await blobs.get(missing)).toBeUndefined();

    const sha = await blobs.put("original");
    await writeFile(join(dataDir, "blobs", sha), zstdCompressSync(Buffer.from("tampered")));
    await expect(blobs.get(sha)).rejects.toThrow(/corrupt/);
  });
});
