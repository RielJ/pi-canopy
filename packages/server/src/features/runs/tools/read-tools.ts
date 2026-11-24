/**
 * Git-backed `read`, `ls`, and `grep` for discuss threads (spec §12.2). Each reads the root repo at
 * the thread's fixed commit through git objects, never the working tree.
 */
import type { Context } from "@earendil-works/chord/context";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
  type ConversationId,
  defineTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
  type ImageMimeType,
} from "@pi-canopy/shared/api/image-attachment";
import { z } from "zod";
import { entryAt, grepTree, listTree, readBlob, type GitTree, type TreeEntry } from "./git-tree";
import { normalizeRepoPath } from "./paths";
import { toolParameters } from "./schema";

export type ReadLimits = {
  /** Lines `read` returns per call. */
  readonly readLines: number;
  /** UTF-8 bytes of text any read tool returns per call. */
  readonly textBytes: number;
  /** Entries `ls` returns. */
  readonly lsEntries: number;
  /** Matches `grep` returns. */
  readonly grepMatches: number;
};

export const DEFAULT_READ_LIMITS: ReadLimits = {
  readLines: 2000,
  textBytes: 50 * 1024,
  lsEntries: 500,
  grepMatches: 200,
};

/** Bytes of a blob `read` loads before slicing lines; larger files are read up to here. */
const MAX_BLOB_BYTES = 8 * 1024 * 1024;

/** Resolves the repo and commit for the calling conversation; undefined when it is not a discuss thread. */
export type ResolveTree = (input: {
  readonly conversationId: ConversationId;
  readonly context: Context;
}) => Promise<GitTree | undefined>;

type Output = ToolExecutionResult<{ readonly truncated: boolean }>;

function fail(text: string): Output {
  return { output: [{ type: "text", text }], isError: true };
}

function ok(content: (TextContent | ImageContent)[], truncated: boolean): Output {
  return { output: content, details: { truncated } };
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

const ReadArgs = z.strictObject({
  path: z.string().describe("Repo-relative file path, e.g. src/index.ts."),
  offset: z.int().min(1).optional().describe("1-based line to start at. Default 1."),
  limit: z.int().min(1).optional().describe("Most lines to return. Default and max 2000."),
});

const LsArgs = z.strictObject({
  path: z.string().optional().describe("Repo-relative directory. Default: the repository root."),
});

const GrepArgs = z.strictObject({
  pattern: z.string().min(1).describe("Extended regular expression (git grep -E)."),
  path: z
    .string()
    .optional()
    .describe("Repo-relative directory to search. Default: the whole repository."),
  glob: z
    .string()
    .optional()
    .describe(
      "File filter such as *.ts or src/**/*.test.ts. Without a slash it matches at any depth.",
    ),
  ignoreCase: z.boolean().optional().describe("Case-insensitive match. Default false."),
});

/** Detect an image by its magic bytes; returns undefined for anything else. */
export function imageMimeType(bytes: Buffer): ImageMimeType | undefined {
  const mime = sniff(bytes);
  return mime !== undefined && IMAGE_MIME_TYPES.includes(mime) ? mime : undefined;
}

function sniff(bytes: Buffer): ImageMimeType | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  const head = bytes.subarray(0, 12).toString("latin1");
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  return undefined;
}

function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** Keep whole lines while the text stays under `maxBytes`. */
function fitLines(lines: readonly string[], maxBytes: number): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const size = utf8Bytes(line) + 1;
    if (bytes + size > maxBytes && kept.length > 0) break;
    kept.push(bytes + size > maxBytes ? line.slice(0, maxBytes) : line);
    bytes += size;
  }
  return kept;
}

async function readFile(
  tree: GitTree,
  entry: TreeEntry,
  input: {
    readonly path: string;
    readonly offset: number;
    readonly limit: number;
    readonly limits: ReadLimits;
  },
  context: Context,
): Promise<Output> {
  const blob = await readBlob(tree, entry.oid, MAX_BLOB_BYTES, context);
  if (!blob.ok) return fail(blob.reason);
  const { bytes } = blob.value;
  const mime = imageMimeType(bytes);
  if (mime !== undefined) {
    if (blob.value.truncated || bytes.length > MAX_IMAGE_BYTES) {
      return fail(
        `${input.path} is an image of ${entry.size ?? bytes.length} bytes; the limit is ${MAX_IMAGE_BYTES} bytes.`,
      );
    }
    return ok([{ type: "image", data: bytes.toString("base64"), mimeType: mime }], false);
  }
  if (isBinary(bytes))
    return fail(`${input.path} is a binary file (${entry.size ?? bytes.length} bytes).`);

  const all = bytes.toString("utf8").split("\n");
  if (all.at(-1) === "") all.pop();
  const total = blob.value.truncated ? undefined : all.length;
  if (input.offset > all.length && all.length > 0) {
    return fail(`Offset ${input.offset} is past the end of ${input.path} (${all.length} lines).`);
  }
  const window = all.slice(input.offset - 1, input.offset - 1 + input.limit);
  const kept = fitLines(window, input.limits.textBytes);
  const last = input.offset - 1 + kept.length;
  const more = blob.value.truncated || last < all.length;
  let text = kept.join("\n");
  if (more) {
    const of = total === undefined ? `the first ${MAX_BLOB_BYTES} bytes` : `${total} lines`;
    text += `\n\n[Showing lines ${input.offset}-${last} of ${of}. Use offset=${last + 1} to continue.]`;
  }
  return ok([{ type: "text", text }], more);
}

export function createReadTools(input: {
  readonly resolveTree: ResolveTree;
  readonly limits?: ReadLimits;
}): ToolRegistration[] {
  const limits = input.limits ?? DEFAULT_READ_LIMITS;
  const outputLimits = {
    maxBytes: limits.textBytes * 2,
    maxLines: limits.readLines + 50,
    retain: "head",
  } as const;

  const notDiscuss = (): Output => fail("This tool is only available in discuss threads.");
  const treeFor = (
    api: { readonly conversationId: ConversationId },
    context: Context,
  ): Promise<GitTree | undefined> =>
    input.resolveTree({ conversationId: api.conversationId, context });

  const read = defineTool({
    name: "read",
    description:
      "Read a file from the repository at this thread's commit. Uncommitted changes are not visible. " +
      `Returns up to ${limits.readLines} lines; use offset and limit for more. PNG, JPEG, GIF, and WebP files return the image.`,
    parameters: toolParameters(ReadArgs),
    // Reads an immutable git object at a fixed commit: a rerun after a restart returns the same result.
    replay: "safe",
    outputLimits,
    execute: async (rawArgs, api, context) => {
      const args = ReadArgs.safeParse(rawArgs);
      if (!args.success) return fail(z.prettifyError(args.error));
      const path = normalizeRepoPath(args.data.path);
      if (!path.ok) return fail(path.reason);
      if (path.path === "") return fail("read needs a file path; use ls for directories.");
      const tree = await treeFor(api, context);
      if (tree === undefined) return notDiscuss();
      const entry = await entryAt(tree, path.path, context);
      if (!entry.ok) return fail(entry.reason);
      switch (entry.value.kind) {
        case "file":
          return readFile(
            tree,
            entry.value,
            {
              path: path.path,
              offset: args.data.offset ?? 1,
              limit: Math.min(args.data.limit ?? limits.readLines, limits.readLines),
              limits,
            },
            context,
          );
        case "directory":
          return fail(`${path.path} is a directory; use ls.`);
        case "symlink":
          return fail(`${path.path} is a symlink; symlinks are not followed.`);
        case "submodule":
          return fail(`${path.path} is a submodule; its files are not in this repository.`);
        default: {
          const _exhaustive: never = entry.value.kind;
          return fail(`Unknown entry kind: ${String(_exhaustive)}`);
        }
      }
    },
  });

  const ls = defineTool({
    name: "ls",
    description:
      "List a directory of the repository at this thread's commit. Directories end in /, symlinks show as name@.",
    parameters: toolParameters(LsArgs),
    // Lists an immutable tree object at a fixed commit: a rerun returns the same result.
    replay: "safe",
    outputLimits,
    execute: async (rawArgs, api, context) => {
      const args = LsArgs.safeParse(rawArgs);
      if (!args.success) return fail(z.prettifyError(args.error));
      const path = normalizeRepoPath(args.data.path ?? "");
      if (!path.ok) return fail(path.reason);
      const tree = await treeFor(api, context);
      if (tree === undefined) return notDiscuss();
      const listing = await listTree(tree, path.path, context);
      if (!listing.ok) return fail(listing.reason);
      const names = listing.value.map((e) => {
        if (e.kind === "directory" || e.kind === "submodule") return `${e.name}/`;
        if (e.kind === "symlink") return `${e.name}@`;
        return e.name;
      });
      const shown = names.slice(0, limits.lsEntries);
      const truncated = shown.length < names.length;
      if (shown.length === 0) return ok([{ type: "text", text: "(empty directory)" }], false);
      const note = truncated ? `\n\n[Showing ${shown.length} of ${names.length} entries.]` : "";
      const text = shown.join("\n") + note;
      return ok([{ type: "text", text }], truncated);
    },
  });

  const grep = defineTool({
    name: "grep",
    description:
      "Search file contents in the repository at this thread's commit (git grep -E). Returns path:line: text. " +
      "Binary files are skipped. Uncommitted changes are not visible.",
    parameters: toolParameters(GrepArgs),
    // Searches immutable objects at a fixed commit: a rerun returns the same result.
    replay: "safe",
    outputLimits,
    execute: async (rawArgs, api, context) => {
      const args = GrepArgs.safeParse(rawArgs);
      if (!args.success) return fail(z.prettifyError(args.error));
      const path = normalizeRepoPath(args.data.path ?? "");
      if (!path.ok) return fail(path.reason);
      const glob = args.data.glob;
      if (glob !== undefined) {
        const checked = normalizeRepoPath(glob);
        if (!checked.ok) return fail(`glob: ${checked.reason}`);
      }
      const tree = await treeFor(api, context);
      if (tree === undefined) return notDiscuss();
      const result = await grepTree(
        tree,
        {
          pattern: args.data.pattern,
          dir: path.path,
          glob,
          ignoreCase: args.data.ignoreCase ?? false,
          maxBytes: limits.textBytes * 4,
        },
        context,
      );
      if (!result.ok) return fail(result.reason);
      const rows = result.value.matches.map((m) => `${m.path}:${m.line}: ${m.text}`);
      const shown = fitLines(rows.slice(0, limits.grepMatches), limits.textBytes);
      const truncated = result.value.truncated || shown.length < rows.length;
      if (shown.length === 0) return ok([{ type: "text", text: "No matches." }], false);
      const note = truncated
        ? `\n\n[Showing the first ${shown.length} matches; more exist. Narrow the path, glob, or pattern.]`
        : "";
      return ok([{ type: "text", text: shown.join("\n") + note }], truncated);
    },
  });

  return [read, ls, grep];
}
