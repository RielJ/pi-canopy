/**
 * K8: the diff the manual-bar reviewer reads. A Build node's whole diff can be megabytes (lockfiles,
 * recorded fixtures, images), which once made `git diff` overflow and the reviewer judge an empty
 * diff three times. So this reads `--numstat` first, leaves out the files a reviewer cannot judge
 * (listed by name instead), diffs only the rest, and puts the files the bars are about first.
 */
import { git } from "@/features/threads/repo";
import { cutDiff } from "./manual-review";

type GitRun = typeof git;

export type ChangedFile = {
  readonly path: string;
  /** Lines added; `undefined` for a binary file. */
  readonly added: number | undefined;
  readonly deleted: number | undefined;
};

export type ReviewDiff =
  | { readonly kind: "ok"; readonly diff: string }
  | { readonly kind: "failed" };

/** A file with more changed lines than this is listed, not shown. */
export const REVIEW_MAX_FILE_LINES = 2_000;
/** The most withheld files listed by name. */
const MAX_WITHHELD_LISTED = 150;

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "uv.lock",
  "poetry.lock",
  "pipfile.lock",
  "cargo.lock",
  "gemfile.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
]);
const GENERATED = /\.(min\.js|min\.css|map)$/;
const FIXTURE_DIRS = new Set([
  "fixtures",
  "__fixtures__",
  "__snapshots__",
  "snapshots",
  "testdata",
]);

/** `git diff --numstat -z --no-renames` output as files. */
export function parseNumstat(stdout: string): ChangedFile[] {
  return stdout
    .split("\0")
    .filter((entry) => entry.length > 0)
    .flatMap((entry) => {
      const [added, deleted, ...rest] = entry.split("\t");
      const path = rest.join("\t");
      if (added === undefined || deleted === undefined || path === "") return [];
      return [{ path, added: count(added), deleted: count(deleted) }];
    });
}

function count(field: string): number | undefined {
  return field === "-" ? undefined : Number(field);
}

/** Why a file's contents are left out of the review, or `undefined` to show it. */
export function withheldReason(file: ChangedFile): string | undefined {
  const segments = file.path.toLowerCase().split("/");
  const name = segments.at(-1) ?? "";
  if (file.added === undefined || file.deleted === undefined) return "binary";
  if (LOCKFILES.has(name) || name.endsWith(".lock")) return "lockfile";
  if (GENERATED.test(name)) return "generated";
  if (name.endsWith(".snap") || segments.slice(0, -1).some((dir) => FIXTURE_DIRS.has(dir))) {
    return "fixture";
  }
  if (file.added + file.deleted > REVIEW_MAX_FILE_LINES) {
    return `over ${REVIEW_MAX_FILE_LINES} changed lines`;
  }
  return undefined;
}

/** Words that say nothing about which file a bar is about. */
const STOP_WORDS = new Set(
  (
    "the and for with that this from into are its has have each when all any not but can use " +
    "one two who what which should must will does also than then there their them they you your " +
    "src app lib features feature shared frontend backend index test tests spec ts tsx js jsx py " +
    "mjs cjs css html json md"
  ).split(" "),
);

/** Whether `text` names `path`, in full or by a file name of 4+ characters. */
function names(text: string, path: string): boolean {
  const name = path.split("/").at(-1) ?? path;
  return text.includes(path) || (name.length >= 4 && text.includes(name));
}

function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP_WORDS.has(raw)) continue;
    out.add(raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw);
  }
  return out;
}

/**
 * `paths` in the order the reviewer should read them: files the bars name, then by how many of
 * the bars' words the path shares, then files the brief or note (`mentions`) name, then git's
 * order. The bars outrank the brief: thread 5868's brief named most backend files in a seams
 * table, and those crowded out the frontend files its bar was about.
 */
export function rankFiles(
  paths: readonly string[],
  context: { readonly bars: readonly string[]; readonly mentions: string },
): string[] {
  const barText = context.bars.join("\n");
  const barWords = words(barText);
  const score = (path: string) => {
    let shared = 0;
    for (const word of words(path)) if (barWords.has(word)) shared += 1;
    const byBars = names(barText, path) ? 10_000 : 0;
    const byMentions = names(context.mentions, path) ? 1 : 0;
    return byBars + shared * 10 + byMentions;
  };
  return paths
    .map((path, index) => ({ path, index, score: score(path) }))
    .toSorted((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.path);
}

/** Splits a unified diff into one chunk per file, keyed by the path in its header. */
function chunksByPath(diff: string, paths: readonly string[]): Map<string, string> {
  const byHeader = new Map(paths.map((path) => [`diff --git a/${path} b/${path}`, path]));
  const out = new Map<string, string>();
  for (const chunk of diff.split(/^(?=diff --git )/m)) {
    if (chunk.trim() === "") continue;
    const [header = ""] = chunk.split("\n", 1);
    out.set(byHeader.get(header) ?? header, chunk.replace(/\n$/, ""));
  }
  return out;
}

function withheldText(files: readonly { file: ChangedFile; reason: string }[]): string {
  if (files.length === 0) return "";
  const listed = files
    .slice(0, MAX_WITHHELD_LISTED)
    .map(({ file, reason }) =>
      file.added === undefined
        ? `- ${file.path} (${reason})`
        : `- ${file.path} (${reason}, +${file.added} −${file.deleted ?? 0})`,
    );
  const more = files.length - listed.length;
  return [
    "Changed but not shown (contents left out):",
    ...listed,
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/** The diff the reviewer gets for `worktree` since `startSha`; `failed` when git cannot read it. */
export async function readReviewDiff(
  input: {
    readonly worktree: string;
    readonly startSha: string;
    readonly bars: readonly string[];
    /** The brief and the builder's note: a file named there is shown first. */
    readonly mentions: string;
  },
  run: GitRun = git,
): Promise<ReviewDiff> {
  const base = ["-c", "core.quotePath=false", "--literal-pathspecs", "diff", "--no-renames"];
  const stat = await run(input.worktree, [...base, "--numstat", "-z", input.startSha, "--"]);
  if (stat.kind !== "ok") return { kind: "failed" };
  const files = parseNumstat(stat.stdout);
  const withheld: { file: ChangedFile; reason: string }[] = [];
  const shown: string[] = [];
  for (const file of files) {
    const reason = withheldReason(file);
    if (reason === undefined) shown.push(file.path);
    else withheld.push({ file, reason });
  }
  let body = "";
  if (shown.length > 0) {
    const diff = await run(input.worktree, [...base, "--no-color", input.startSha, "--", ...shown]);
    if (diff.kind !== "ok") return { kind: "failed" };
    const chunks = chunksByPath(diff.stdout, shown);
    const ordered = rankFiles(shown, input).flatMap((path) => {
      const chunk = chunks.get(path);
      chunks.delete(path);
      return chunk === undefined ? [] : [chunk];
    });
    body = cutDiff([...ordered, ...chunks.values()].join("\n"));
  }
  return {
    kind: "ok",
    diff: [body, withheldText(withheld)].filter((part) => part !== "").join("\n\n"),
  };
}
