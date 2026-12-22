/**
 * Tracker FR-R10: model-written title, kind and tags for a task filed from free text (the
 * Tracker's + New task, and Improve). The task starts with placeholders: the text's first line,
 * and kind `question` (Improve: `feature`). In the background, the harness's small model replies
 * with strict JSON through `oneShot`, and each field the user has not edited since creation takes
 * the model's value. A failed call (or no small model) keeps the placeholders and logs one debug
 * line whose message starts with `task fields:`.
 */
import { MAX_TAGS_PER_THREAD, normalizeTag, TAG_PATTERN } from "@pi-canopy/shared/keys";
import { type TaskKind, TaskKindSchema } from "@pi-canopy/shared/tasks/task";
import type { Logger } from "pino";
import { z } from "zod";
import type { OneShotRequest, OneShotResult } from "@/features/harness/port/one-shot";

export const TASK_FIELDS_SYSTEM_PROMPT = [
  "You label tasks in a software project's tracker.",
  'Reply with one JSON object only, no markdown: {"title": string, "kind": string, "tags": string[]}.',
  "title: one sentence of at most 10 words that states the problem, in the language of the text.",
  'kind: "bug" when something is broken, "feature" for new behaviour, "question" for a design decision.',
  "tags: 0 to 3 lowercase words joined by -, e.g. graph-layout.",
].join(" ");

/** The most characters (code points) of the text the request sends. */
const TEXT_MAX = 2_000;
/** The most characters (code points) a model-written title keeps. */
const MODEL_TITLE_MAX = 80;

/** The fields a model reply sets. */
export type TaskFields = {
  readonly title: string;
  readonly kind: TaskKind;
  readonly tags: readonly string[];
};

const ReplySchema = z.object({
  title: z.string(),
  kind: TaskKindSchema,
  tags: z.array(z.string()).default([]),
});

const QUOTES = /^["'`“”‘’«»„]+|["'`“”‘’«»„]+$/gu;

/**
 * A model reply as a title: the first non-empty line, trimmed, without wrapping quotes or a
 * trailing period, cut to {@link MODEL_TITLE_MAX} code points. Undefined when nothing is left.
 */
function cleanTitle(reply: string): string | undefined {
  const line = reply
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== "");
  if (line === undefined) return undefined;
  const bare = line.replace(QUOTES, "").trim().replace(/\.+$/u, "").trim();
  const cut = Array.from(bare).slice(0, MODEL_TITLE_MAX).join("").trim();
  return cut === "" ? undefined : cut;
}

/** The reply's JSON object (a Markdown code fence around it is allowed), or undefined. */
function replyOf(reply: string): z.infer<typeof ReplySchema> | undefined {
  const bare = reply
    .trim()
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");
  try {
    const parsed = ReplySchema.safeParse(JSON.parse(bare));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A model reply as task fields, or undefined when it is not the asked-for JSON or has no title.
 * Tags are normalised; invalid ones and duplicates are dropped, then at most
 * {@link MAX_TAGS_PER_THREAD} are kept.
 */
export function parseTaskFields(reply: string): TaskFields | undefined {
  const parsed = replyOf(reply);
  if (parsed === undefined) return undefined;
  const title = cleanTitle(parsed.title);
  if (title === undefined) return undefined;
  const tags = [
    ...new Set(parsed.tags.map(normalizeTag).filter((tag) => TAG_PATTERN.test(tag))),
  ].slice(0, MAX_TAGS_PER_THREAD);
  return { title, kind: parsed.kind, tags };
}

/**
 * Applies model fields to `taskId`, skipping each field edited since creation. `null` fields mean
 * the call failed: nothing changes, and the task stops waiting.
 */
export type ApplyTaskFields = (input: {
  readonly taskId: string;
  readonly fields: TaskFields | null;
}) => "updated" | "kept" | "not_found";

export type NameTask = (input: {
  readonly taskId: string;
  readonly projectId: string;
  readonly text: string;
}) => { readonly done: Promise<void> };

export function createTaskNamer({
  oneShot,
  apply,
  log,
  signal,
}: {
  /** The harness's bare completion; the small model is the harness's setting. */
  readonly oneShot: (request: OneShotRequest) => Promise<OneShotResult>;
  readonly apply: ApplyTaskFields;
  readonly log: Pick<Logger, "debug">;
  /** Aborts calls in flight when the server closes. */
  readonly signal: AbortSignal;
}): NameTask {
  async function fieldsFor(input: Parameters<NameTask>[0]): Promise<TaskFields | null> {
    const result = await oneShot({
      system: TASK_FIELDS_SYSTEM_PROMPT,
      input: Array.from(input.text.trim()).slice(0, TEXT_MAX).join(""),
      signal,
    });
    if (!result.ok) {
      log.debug(
        { taskId: input.taskId, reason: result.error.reason },
        "task fields: no reply, keeping the placeholders",
      );
      return null;
    }
    const fields = parseTaskFields(result.value);
    if (fields === undefined) {
      log.debug({ taskId: input.taskId }, "task fields: bad reply, keeping the placeholders");
    }
    return fields ?? null;
  }

  async function run(input: Parameters<NameTask>[0]): Promise<void> {
    const fields = await fieldsFor(input);
    const outcome = apply({ taskId: input.taskId, fields });
    if (fields !== null) log.debug({ taskId: input.taskId, outcome }, "task fields: model fields");
  }

  return (input) => ({
    done: run(input).catch((err: unknown) => {
      log.debug({ err, taskId: input.taskId }, "task fields: apply failed");
    }),
  });
}
