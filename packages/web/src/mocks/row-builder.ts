import type { JsonObject } from "@pi-canopy/shared/json";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type {
  AssistantPart,
  ImagePart,
  ToolCallView,
  ToolKind,
  UserPart,
} from "@pi-canopy/shared/transcript/transcript-parts";
import type {
  AssistantRow,
  EarlierRow,
  FailureRow,
  GapRow,
  LiveRow,
  MilestoneRow,
  NoticeRow,
  PulledRow,
  QueuedRow,
  ReplyEnd,
  SynthesisRow,
  UserRow,
} from "@pi-canopy/shared/transcript/transcript-rows";

/**
 * Builders for contract transcript rows (`@pi-canopy/shared/transcript`). Keys are
 * `<kind letter><seq>` so a row keeps its key across upserts; `seq` orders rows. Every tool call
 * carries `kind` and `paths`, as the server's adapter writes them.
 */

/** The epoch ms the mock rows count from; a row's `at` is this plus its `seq`. */
export const MOCK_EPOCH = 1_700_000_000_000;

/** The usage footer of a finished turn in the mocks. */
export const MOCK_USAGE = {
  model: "claude-opus-5-5",
  input: 1840,
  output: 412,
  cacheRead: 12_288,
  cacheWrite: 0,
} as const;

export function textPart(markdown: string): AssistantPart & { type: "text" } {
  return { type: "text", markdown };
}

export function thinkingPart(text: string): AssistantPart & { type: "thinking" } {
  return { type: "thinking", text, redacted: false };
}

export function imagePart(image: { data: string; mimeType: string }): ImagePart {
  return { type: "image", mimeType: image.mimeType, data: image.data };
}

/** The tool kind the adapter would give a Pi tool name. */
function kindOf(name: string): ToolKind {
  switch (name) {
    case "read":
      return "read";
    case "grep":
    case "find":
    case "ls":
      return "search";
    case "run":
    case "bash":
      return "shell";
    case "edit":
      return "edit";
    case "write":
      return "write";
    case "ask_user":
      return "ask";
    default:
      return "other";
  }
}

function stringArg(args: JsonObject, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

/** The one-line target of a call: its path, command or URL. */
function summaryOf(args: JsonObject): string {
  const argv = args["argv"];
  if (Array.isArray(argv)) return argv.map(String).join(" ");
  return (
    stringArg(args, "path") ??
    stringArg(args, "command") ??
    stringArg(args, "url") ??
    stringArg(args, "title") ??
    stringArg(args, "question") ??
    ""
  );
}

/**
 * A tool call. `kind`, `paths` and `argsSummary` come from the name and args unless given. It starts
 * `running`; pass `status` and `result` for a finished call.
 */
export function toolCall({
  id,
  name,
  args = {},
  ...rest
}: {
  id: string;
  name: string;
  args?: JsonObject;
} & Partial<Omit<ToolCallView, "type" | "id" | "name" | "args">>): ToolCallView {
  const kind = rest.kind ?? kindOf(name);
  const path = stringArg(args, "path");
  return {
    type: "toolCall",
    id,
    name,
    kind,
    paths:
      rest.paths ?? (path !== undefined && ["read", "edit", "write"].includes(kind) ? [path] : []),
    argsSummary: rest.argsSummary ?? summaryOf(args),
    args,
    status: "running",
    ...rest,
  };
}

/** `call` with a result joined in, as the server's join writes it. */
export function finishedCall(
  call: ToolCallView,
  result: { text: string; images?: readonly ImagePart[]; isError?: boolean; exitCode?: number },
): ToolCallView {
  return {
    ...call,
    status: result.isError === true ? "error" : "done",
    result: { text: result.text, images: [...(result.images ?? [])] },
    ...(result.isError === true ? { error: result.text } : {}),
    ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
  };
}

export function userRow({
  seq,
  text,
  images = [],
  forkable = true,
}: {
  seq: number;
  text: string;
  images?: readonly { data: string; mimeType: string }[];
  forkable?: boolean;
}): UserRow {
  const parts: UserPart[] = [{ type: "text", markdown: text }, ...images.map(imagePart)];
  return { key: `u${seq}`, seq, kind: "user", at: MOCK_EPOCH + seq, parts, forkable };
}

export function assistantRow({
  seq,
  parts,
  end = "done",
  error,
  turnEnd = false,
  usage,
  forkable = end === "done",
}: {
  seq: number;
  parts: readonly AssistantPart[];
  end?: ReplyEnd;
  error?: string;
  turnEnd?: boolean;
  /** Set on a turn end only; `null`: the harness did not report usage. */
  usage?: AssistantRow["usage"];
  forkable?: boolean;
}): AssistantRow {
  return {
    key: `a${seq}`,
    seq,
    kind: "assistant",
    at: MOCK_EPOCH + seq,
    parts: [...parts],
    end,
    ...(error === undefined ? {} : { error }),
    turnEnd,
    ...(usage === undefined ? {} : { usage }),
    forkable,
  };
}

export function noticeRow(
  input: Pick<NoticeRow, "seq" | "notice"> & Partial<Omit<NoticeRow, "key" | "kind">>,
): NoticeRow {
  const { notice, seq, text = NOTICE_TEXT[notice], ...rest } = input;
  return { key: `n${seq}`, kind: "notice", notice, seq, text, ...rest };
}

const NOTICE_TEXT: Record<NoticeRow["notice"], string> = {
  compaction: "Context compacted",
  reset: "Context reset",
  skill_missing: "A skill the thread asked for is missing.",
  extension_failed: "An extension failed.",
  sign_off: "Sign-off",
  budget_reached: "The budget was reached.",
  edit_landing: "Edits landed.",
  output_limit: "The model hit its output limit.",
  merge_conflict: "A merge conflicted.",
  reopen_stopped: "Reopening stopped.",
  custom: "An extension message.",
  command: "$ ls (exit 0)",
};

export function gapRow({ seq, before, after }: Pick<GapRow, "seq" | "before" | "after">): GapRow {
  return { key: `gap${seq}`, seq, kind: "gap", before, after };
}

export function earlierRow({ seq, before }: Pick<EarlierRow, "seq" | "before">): EarlierRow {
  return { key: "earlier", seq, kind: "earlier", before };
}

/** The reply being streamed. Its key is always `live`. */
export function liveRow({
  seq,
  parts,
  retry,
}: {
  seq: number;
  parts: readonly AssistantPart[];
  retry?: LiveRow["retry"];
}): LiveRow {
  return {
    key: "live",
    seq,
    kind: "live",
    parts: [...parts],
    ...(retry === undefined ? {} : { retry }),
  };
}

export function queuedRow({
  seq,
  mode,
  text,
  imageCount = 0,
}: Pick<QueuedRow, "seq" | "mode" | "text"> & { imageCount?: number }): QueuedRow {
  return { key: `q${seq}`, seq, kind: "queued", mode, text, imageCount };
}

export function failureRow({
  seq,
  text,
  retryable = false,
}: Pick<FailureRow, "seq" | "text"> & { retryable?: boolean }): FailureRow {
  return { key: `f${seq}`, seq, kind: "failure", text, retryable };
}

export function milestoneRow(input: Omit<MilestoneRow, "key" | "kind">): MilestoneRow {
  return { key: `m${input.seq}`, kind: "milestone", ...input };
}

export function synthesisRow(input: Omit<SynthesisRow, "key" | "kind">): SynthesisRow {
  return { key: `s${input.seq}`, kind: "synthesis", ...input };
}

export function pulledRow(input: Omit<PulledRow, "key" | "kind">): PulledRow {
  return { key: `p${input.seq}`, kind: "pulled", ...input };
}

/** A composer with no run and every busy option; `settings` has no model configured. */
export function idleComposer(overrides: Partial<ComposerState> = {}): ComposerState {
  return {
    running: false,
    busyOptions: ["steer", "followUp", "interrupt"],
    banner: null,
    settings: {
      model: null,
      thinkingLevel: null,
      needsYouMode: "ask_user",
      buildExecution: "queued",
      autoComplete: false,
      extraInstructions: null,
    },
    ...overrides,
  };
}
