/**
 * Tracker FR-R10: model-written title, kind and tags for a task filed from free text (the
 * Tracker's + New task, and Improve). The task starts with placeholders: the text's first line,
 * and kind `question` (Improve: `feature`). In the background, the project's default model replies
 * with strict JSON, and each field the user has not edited since creation takes the model's value.
 * A failed call keeps the placeholders and logs one debug line whose message starts with
 * `task fields:`, like `threads/title/thread-namer.ts`.
 */
import type { Models } from "@earendil-works/pi-ai";
import { type TaskKind, TaskKindSchema } from "@pi-canopy/shared/tasks/task";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { MAX_TAGS_PER_THREAD, normalizeTag, TAG_PATTERN } from "@pi-canopy/shared/threads/tags";
import type { Logger } from "pino";
import { z } from "zod";
import { cleanTitle, completeText } from "@/features/threads/title/model-title";

const FIELDS_MAX_TOKENS = 200;

export const TASK_FIELDS_SYSTEM_PROMPT = [
  "You label tasks in a software project's tracker.",
  'Reply with one JSON object only, no markdown: {"title": string, "kind": string, "tags": string[]}.',
  "title: one sentence of at most 10 words that states the problem, in the language of the text.",
  'kind: "bug" when something is broken, "feature" for new behaviour, "question" for a design decision.',
  "tags: 0 to 3 lowercase words joined by -, e.g. graph-layout.",
].join(" ");

/**
 * Asks `model` for the fields of the task described by `text`, and returns the raw reply. Rejects
 * on a model error. Injectable, so tests stub it instead of calling a model.
 */
export type GenerateTaskFields = (input: {
  readonly model: ModelRef;
  readonly text: string;
}) => Promise<string>;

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

/** The production {@link GenerateTaskFields}: one `completeSimple` call on the given model. */
export function createModelTaskFieldsGenerator(
  models: Pick<Models, "getModel" | "completeSimple">,
): GenerateTaskFields {
  return ({ model, text }) =>
    completeText(models, {
      model,
      systemPrompt: TASK_FIELDS_SYSTEM_PROMPT,
      text,
      maxTokens: FIELDS_MAX_TOKENS,
    });
}

/**
 * Applies model fields to `taskId`, skipping each field edited since creation. `null` fields mean
 * the call failed: nothing changes, and the task stops waiting.
 */
export type ApplyTaskFields = (input: {
  readonly taskId: string;
  readonly fields: TaskFields | null;
}) => Promise<"updated" | "kept" | "not_found">;

export type NameTask = (input: {
  readonly taskId: string;
  readonly projectId: string;
  readonly text: string;
}) => { readonly done: Promise<void> };

export function createTaskNamer({
  generate,
  model,
  apply,
  log,
}: {
  readonly generate: GenerateTaskFields;
  /** The project's default model, or null when none is set. */
  readonly model: (projectId: string) => ModelRef | null | undefined;
  readonly apply: ApplyTaskFields;
  readonly log: Pick<Logger, "debug">;
}): NameTask {
  async function fieldsFor(input: Parameters<NameTask>[0]): Promise<TaskFields | null> {
    const ref = model(input.projectId);
    if (ref == null) {
      log.debug({ taskId: input.taskId }, "task fields: no model, keeping the placeholders");
      return null;
    }
    try {
      const fields = parseTaskFields(await generate({ model: ref, text: input.text }));
      if (fields === undefined) {
        log.debug({ taskId: input.taskId }, "task fields: bad reply, keeping the placeholders");
      }
      return fields ?? null;
    } catch (err: unknown) {
      log.debug(
        { err, taskId: input.taskId },
        "task fields: call failed, keeping the placeholders",
      );
      return null;
    }
  }

  async function run(input: Parameters<NameTask>[0]): Promise<void> {
    const fields = await fieldsFor(input);
    const outcome = await apply({ taskId: input.taskId, fields });
    if (fields !== null) log.debug({ taskId: input.taskId, outcome }, "task fields: model fields");
  }

  return (input) => ({
    done: run(input).catch((err: unknown) => {
      log.debug({ err, taskId: input.taskId }, "task fields: apply failed");
    }),
  });
}
