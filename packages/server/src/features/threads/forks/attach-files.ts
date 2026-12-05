/**
 * `propose_threads` `attach` (brief attachments): store each attached file, or its line range, from
 * the project's repository in the blob store when the plan is written, and put one reference line
 * per file in the node's brief (`brief-attachments.ts`). The planner names a path instead of
 * writing the file out, so a whole-feature plan fits its output budget, and the node opens the copy
 * with `recall`, so the text never rides in every request or fork.
 *
 * Why a blob and not a file: the data dir is protected from every node's `read` (build-guard.ts,
 * outside-paths.ts), and `recall` of a bare sha is open to every role and needs no grant.
 *
 * Only files inside the repository are read (after resolving symlinks), never its `.git`, and
 * never a binary file. Sizes stay capped per file, per node and per call: they bound what one plan
 * writes to disk and what one `recall` page has to page through.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ProposedThread } from "@pi-canopy/shared/threads/agent-tools";
import {
  withAttachedFiles,
  type AttachedExcerpt,
  type AttachedRef,
  type BriefAttachment,
} from "@pi-canopy/shared/threads/brief-attachments";
import type { BlobStore } from "@/features/context-economy/blob-store";

/** Most bytes one attached file or range copies; about 25k tokens. */
export const MAX_EXCERPT_BYTES = 100_000;
/** Most attached bytes in one node's brief. */
export const MAX_NODE_ATTACHED_BYTES = 200_000;
/** Most attached bytes across one `propose_threads` call (it is one stored plan). */
export const MAX_CALL_ATTACHED_BYTES = 600_000;
/** A file over this is not read at all, even for a short range. */
const MAX_FILE_BYTES = 5_000_000;

type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; message: string };

const failed = (message: string) => ({ ok: false, message }) as const;
const kb = (bytes: number) => `${Math.ceil(bytes / 1000)} KB`;

/** Whether `rel` (from `relative(root, x)`) stays inside `root`, and is not `root` itself. */
function inside(rel: string): boolean {
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** One attachment read from the repository at `repoPath`. */
export async function readExcerpt({
  repoPath,
  attachment,
}: {
  readonly repoPath: string;
  readonly attachment: BriefAttachment;
}): Promise<Outcome<AttachedExcerpt>> {
  const named = `"${attachment.path}"`;
  let root: string;
  try {
    root = await realpath(repoPath);
  } catch {
    return failed(`the repository ${repoPath} is missing`);
  }
  let target: string;
  try {
    target = await realpath(
      isAbsolute(attachment.path) ? attachment.path : join(root, attachment.path),
    );
  } catch {
    return failed(`${named} does not exist in the repository`);
  }
  const rel = relative(root, target);
  if (!inside(rel)) return failed(`${named} is outside the repository`);
  if (rel.split(sep)[0] === ".git") return failed(`${named} is inside .git`);
  const info = await stat(target);
  if (!info.isFile()) return failed(`${named} is not a file`);
  if (info.size > MAX_FILE_BYTES) return failed(`${named} is ${kb(info.size)}, too large to read`);

  const bytes = await readFile(target);
  if (bytes.includes(0)) return failed(`${named} is a binary file`);
  const lines = bytes.toString("utf8").split(/\r?\n/);
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  if (lines.length === 1 && lines[0] === "") return failed(`${named} is empty`);

  const from = attachment.from ?? 1;
  if (from > lines.length)
    return failed(`${named} starts at line ${from}, but the file has ${lines.length} lines`);
  const to = Math.min(attachment.to ?? lines.length, lines.length);
  const text = lines.slice(from - 1, to).join("\n");
  const size = Buffer.byteLength(text);
  if (size > MAX_EXCERPT_BYTES)
    return failed(
      `${named} lines ${from}-${to} are ${kb(size)}; attach line ranges of at most ` +
        `${kb(MAX_EXCERPT_BYTES)} each`,
    );
  return {
    ok: true,
    value: { path: rel.split(sep).join("/"), from, to, lines: lines.length, text },
  };
}

/** A proposed thread after `attach` is stored: the refs ride beside the brief that names them. */
export type AttachedThread = Omit<ProposedThread, "attach"> & {
  /** NC6: the stored files' shas as data, so the blob sweep need not read briefs. Absent: none. */
  readonly attached?: readonly AttachedRef[];
};

/**
 * The call's threads with every `attach` stored and referenced from its brief (and as `attached`
 * data), and the `attach` field dropped. A failure names the node and the file. `repoPath` is the caller's repository and `blobs`
 * the store; without either, a call that attaches anything fails.
 */
export async function attachFiles({
  repoPath,
  blobs,
  threads,
}: {
  readonly repoPath: string | undefined;
  readonly blobs: BlobStore | undefined;
  readonly threads: readonly ProposedThread[];
}): Promise<{ ok: true; threads: AttachedThread[] } | { ok: false; message: string }> {
  const out: AttachedThread[] = [];
  let callBytes = 0;
  for (const thread of threads) {
    const { attach, ...rest } = thread;
    if (attach === undefined || attach.length === 0) {
      out.push(rest);
      continue;
    }
    const node = `"${thread.title}"`;
    if (repoPath === undefined)
      return failed(`${node}: attach needs the thread's repository, and it has none`);
    if (blobs === undefined) return failed(`${node}: attach needs the blob store, and it is off`);
    const excerpts: { excerpt: AttachedExcerpt; purpose: string | undefined }[] = [];
    let nodeBytes = 0;
    for (const attachment of attach) {
      const read = await readExcerpt({ repoPath, attachment });
      if (!read.ok) return failed(`${node}: attach ${read.message}`);
      excerpts.push({ excerpt: read.value, purpose: attachment.purpose });
      nodeBytes += Buffer.byteLength(read.value.text);
    }
    if (nodeBytes > MAX_NODE_ATTACHED_BYTES)
      return failed(
        `${node}: attached files total ${kb(nodeBytes)}; one node takes at most ` +
          `${kb(MAX_NODE_ATTACHED_BYTES)}, so attach narrower line ranges`,
      );
    callBytes += nodeBytes;
    if (callBytes > MAX_CALL_ATTACHED_BYTES)
      return failed(
        `attached files across the plan pass ${kb(MAX_CALL_ATTACHED_BYTES)}; attach narrower ` +
          "line ranges, or attach a shared file to the node that ports it only",
      );
    // After every check, so a refused plan stores nothing. Content-addressed: a rerun rewrites
    // nothing, and two nodes attaching one file share a blob.
    const refs: AttachedRef[] = [];
    for (const { excerpt, purpose } of excerpts) {
      const { text, ...place } = excerpt;
      refs.push({
        ...place,
        sha: await blobs.put(text),
        ...(purpose === undefined ? {} : { purpose }),
      });
    }
    out.push({ ...rest, brief: withAttachedFiles(rest.brief, refs), attached: refs });
  }
  return { ok: true, threads: out };
}
