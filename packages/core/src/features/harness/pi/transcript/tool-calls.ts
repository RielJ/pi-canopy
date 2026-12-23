/**
 * What pi's tools mean in canopy's terms: a tool call's `kind`, the repo-relative `paths` it
 * touched and its one-line target, plus the joined `ToolCallView` (call and result). The saved
 * transcript and, in a later slice, the live events build their calls here so both show the same
 * call.
 */
import { basename, isAbsolute, normalize, relative } from "node:path";
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import { z } from "zod";
import type {
  ImagePart,
  ToolCallView,
  ToolKind,
  ToolStatus,
} from "@pi-canopy/shared/transcript/transcript-parts";

const SUMMARY_MAX = 120;

export interface ToolCallDescription {
  readonly kind: ToolKind;
  /** Repo-relative files or folders the call read or wrote; `[]` for shell and other. */
  readonly paths: string[];
  readonly argsSummary: string;
}

type Args = Readonly<Record<string, unknown>>;

function stringArg(args: Args, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** `path` relative to `cwd`; undefined when it leaves the working directory. */
function repoRelative(cwd: string, path: string): string | undefined {
  const inside = relative(cwd, isAbsolute(path) ? path : normalize(`${cwd}/${path}`));
  if (inside === ".." || inside.startsWith("../") || isAbsolute(inside)) return undefined;
  return inside === "" ? "." : inside;
}

function oneLine(text: string): string {
  const line =
    text
      .split("\n")
      .find((part) => part.trim() !== "")
      ?.trim() ?? "";
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line;
}

const FilesArgSchema = z.array(z.looseObject({ path: z.string().min(1) }));

/** The files of a call that takes several (`files: [{ path }]`), and its one-line target. */
function filesOf(args: Args, cwd: string): Pick<ToolCallDescription, "paths" | "argsSummary"> {
  const files = FilesArgSchema.safeParse(args["files"]).data ?? [];
  const named = files.map(({ path }) => ({ path, rel: repoRelative(cwd, path) }));
  const [first] = named;
  const more = named.length > 1 ? ` and ${named.length - 1} more` : "";
  return {
    paths: [...new Set(named.flatMap(({ rel }) => rel ?? []))],
    argsSummary: first === undefined ? "" : `${first.rel ?? first.path}${more}`,
  };
}

export function describeToolCall(input: {
  readonly name: string;
  readonly args: Args;
  readonly cwd: string;
}): ToolCallDescription {
  const { name, args, cwd } = input;
  const path = stringArg(args, "path");
  const rel = path === undefined ? undefined : repoRelative(cwd, path);
  const paths = rel === undefined ? [] : [rel];
  const target = path === undefined ? "" : (rel ?? path);
  switch (name) {
    case "read":
    case "code_outline":
      return { kind: "read", paths, argsSummary: target };
    // The extensions' tools for several files at once.
    case "read_ranges":
      return { kind: "read", ...filesOf(args, cwd) };
    case "edit_many":
      return { kind: "edit", ...filesOf(args, cwd) };
    case "edit":
      return { kind: "edit", paths, argsSummary: target };
    case "write":
      return { kind: "write", paths, argsSummary: target };
    case "ls":
      return { kind: "search", paths, argsSummary: target };
    case "grep":
    case "find":
    case "ffgrep":
    case "fffind": {
      const pattern = stringArg(args, "pattern") ?? "";
      return {
        kind: "search",
        paths,
        argsSummary: target === "" ? pattern : `${pattern} in ${target}`,
      };
    }
    case "bash":
      return { kind: "shell", paths: [], argsSummary: oneLine(stringArg(args, "command") ?? "") };
    default:
      return {
        kind: "other",
        paths: [],
        argsSummary: oneLine(Object.values(args).find((v) => typeof v === "string") ?? ""),
      };
  }
}

/** A tool's result as pi saved it. */
export interface ToolOutcome {
  readonly text: string;
  readonly images: readonly ImagePart[];
  readonly isError: boolean;
  /** pi's `details`: the edit tool puts its unified `patch` there. */
  readonly details: unknown;
}

const EXIT_CODE = /Command exited with code (\d+)\s*$/;

function exitCodeOf(outcome: ToolOutcome): number | undefined {
  const match = EXIT_CODE.exec(outcome.text);
  if (match?.[1] !== undefined) return Number(match[1]);
  return outcome.isError ? undefined : 0;
}

function patchOf(details: unknown): string | undefined {
  if (typeof details !== "object" || details === null || !("patch" in details)) return undefined;
  return typeof details.patch === "string" && details.patch !== "" ? details.patch : undefined;
}

const MultiRunDetails = z.looseObject({ run: z.string().min(1) });
const HeadlessDetails = z.looseObject({ runDir: z.string().min(1) });

/**
 * The background run a call started, by the id `background/` lists it under: the name of its dir.
 * Only the tools that start one: a follow-up names the same run, whose card stays at its start.
 */
function startedRunOf(name: string, details: unknown): string | undefined {
  switch (name) {
    // superpowers: `{ async, run }`.
    case "plan_multi":
    case "review_multi":
      return MultiRunDetails.safeParse(details).data?.run;
    // subagents: `runDir` only when it runs headless (no tmux).
    case "subagent": {
      const runDir = HeadlessDetails.safeParse(details).data?.runDir;
      return runDir === undefined ? undefined : basename(runDir) || undefined;
    }
    default:
      return undefined;
  }
}

/** Added and removed lines of a unified diff, headers and context excluded. */
function diffStatOf(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/** The status of a call that has no result: `running` while its run goes, else `unanswered`. */
export type PendingStatus = Extract<ToolStatus, "running" | "unanswered">;

export function toolCallView(input: {
  readonly id: string;
  readonly name: string;
  readonly args: Args;
  readonly cwd: string;
  /** Absent: the call has no result (yet). */
  readonly outcome?: ToolOutcome;
  readonly pending: PendingStatus;
}): ToolCallView {
  const { id, name, args, cwd, outcome } = input;
  const described = describeToolCall({ name, args, cwd });
  const parsedArgs = JsonObjectSchema.safeParse(args);
  const base = { type: "toolCall" as const, id, name, ...described };
  const view = { ...base, args: parsedArgs.success ? parsedArgs.data : {} };
  if (outcome === undefined) return { ...view, status: input.pending };
  const patch = described.kind === "edit" ? patchOf(outcome.details) : undefined;
  const exitCode = described.kind === "shell" ? exitCodeOf(outcome) : undefined;
  const backgroundRunId = startedRunOf(name, outcome.details);
  return {
    ...view,
    status: outcome.isError ? "error" : "done",
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(patch === undefined ? {} : { patch, diffStat: diffStatOf(patch) }),
    ...(backgroundRunId === undefined ? {} : { backgroundRunId }),
    result: { text: outcome.text, images: [...outcome.images] },
    ...(outcome.isError ? { error: outcome.text } : {}),
  };
}
