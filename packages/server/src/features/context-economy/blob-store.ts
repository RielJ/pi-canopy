/**
 * Write-once, content-addressed store for raw tool output (spec §6.9): `<dataDir>/blobs/<sha256>`,
 * zstd-compressed, where the name is the SHA-256 of the raw UTF-8 text. A blob is written with
 * `write-file-atomic` (temp file, fsync, rename), so a crash never leaves a partial blob under its
 * final name.
 */
import { createHash } from "node:crypto";
import { access, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import writeFileAtomic from "write-file-atomic";

/** A lowercase hex SHA-256 naming one blob. */
export type BlobSha = string & { readonly __brand: "BlobSha" };

const SHA_PATTERN = /^[0-9a-f]{64}$/;

export function isBlobSha(value: string): value is BlobSha {
  return SHA_PATTERN.test(value);
}

export type BlobStore = {
  /** Store `raw` unless a blob with its hash exists; returns the hash either way. */
  put(raw: string): Promise<BlobSha>;
  /** The raw text, or undefined when no blob has this hash. Throws if the stored bytes do not hash to `sha`. */
  get(sha: BlobSha): Promise<string | undefined>;
};

function shaOf(bytes: Buffer): BlobSha {
  const hex = createHash("sha256").update(bytes).digest("hex");
  if (!isBlobSha(hex)) throw new Error(`sha256 digest is not 64 hex characters: ${hex}`);
  return hex;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export function createBlobStore(input: { readonly dataDir: string }): BlobStore {
  const dir = join(input.dataDir, "blobs");
  const pathOf = (sha: BlobSha): string => join(dir, sha);

  return {
    async put(raw) {
      const bytes = Buffer.from(raw, "utf8");
      const sha = shaOf(bytes);
      const path = pathOf(sha);
      // Write-once: same name, same content, so an existing blob is never rewritten.
      if (await exists(path)) return sha;
      await mkdir(dir, { recursive: true });
      await writeFileAtomic(path, zstdCompressSync(bytes));
      return sha;
    },
    async get(sha) {
      let stored: Buffer;
      try {
        stored = await readFile(pathOf(sha));
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
      const bytes = zstdDecompressSync(stored);
      const actual = shaOf(bytes);
      if (actual !== sha)
        throw new Error(`blob ${sha} is corrupt: its content hashes to ${actual}`);
      return bytes.toString("utf8");
    },
  };
}
