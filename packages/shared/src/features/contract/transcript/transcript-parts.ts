import { z } from "zod";
import { JsonObjectSchema } from "../json";

/** Markdown text. */
export const TextPartSchema = z.object({ type: z.literal("text"), markdown: z.string() });
export type TextPart = z.infer<typeof TextPartSchema>;

/** The model's reasoning. `redacted`: the harness withheld it, so `text` is empty. */
export const ThinkingPartSchema = z.object({
  type: z.literal("thinking"),
  text: z.string(),
  redacted: z.boolean(),
});
export type ThinkingPart = z.infer<typeof ThinkingPartSchema>;

/** An image, as base64. */
export const ImagePartSchema = z.object({
  type: z.literal("image"),
  mimeType: z.string().min(1),
  data: z.string(),
});
export type ImagePart = z.infer<typeof ImagePartSchema>;

/**
 * Where a tool call is. `writing`: the model is still writing the arguments. `waiting`: it waits for
 * approval or an answer. `unanswered`: the run ended before the call got a result.
 */
export const ToolStatusSchema = z.enum([
  "writing",
  "waiting",
  "running",
  "done",
  "error",
  "unanswered",
]);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

/**
 * What a tool call does, set by the adapter. Renderers and activity grouping ("explored 3 files,
 * 2 searches") key off this, never off `name`, for harness tools.
 */
export const ToolKindSchema = z.enum(["read", "search", "shell", "edit", "write", "ask", "other"]);
export type ToolKind = z.infer<typeof ToolKindSchema>;

/** A tool call with its result joined in. The server computes the status; the web only draws it. */
export const ToolCallViewSchema = z.object({
  type: z.literal("toolCall"),
  id: z.string().min(1),
  /**
   * The harness's tool name. Only canopy's own tools (names canopy defines: plan, report, ask, …)
   * may be keyed off it; harness tools use `kind`.
   */
  name: z.string().min(1),
  kind: ToolKindSchema,
  /** Repo-relative files the call read or wrote; `[]` for shell and other. */
  paths: z.array(z.string()),
  /** The one-line target the adapter writes: `src/app.ts`, `pnpm test`. */
  argsSummary: z.string(),
  /** The tool input. Canopy tools parse it with shared schemas (Q2). */
  args: JsonObjectSchema,
  status: ToolStatusSchema,
  /** Shell tools only. */
  exitCode: z.number().int().optional(),
  /** File-edit tools only. */
  diffStat: z
    .object({ added: z.number().int().min(0), removed: z.number().int().min(0) })
    .optional(),
  /** Unified diff, for edit and write. */
  patch: z.string().optional(),
  /** The run a shell call started in the background. */
  backgroundRunId: z.string().min(1).optional(),
  result: z.object({ text: z.string(), images: z.array(ImagePartSchema) }).optional(),
  /** The result text, when the tool failed. */
  error: z.string().optional(),
});
export type ToolCallView = z.infer<typeof ToolCallViewSchema>;

/** What a reply is made of, in order. */
export const AssistantPartSchema = z.discriminatedUnion("type", [
  TextPartSchema,
  ThinkingPartSchema,
  ToolCallViewSchema,
]);
export type AssistantPart = z.infer<typeof AssistantPartSchema>;

/** What a user message is made of. */
export const UserPartSchema = z.discriminatedUnion("type", [TextPartSchema, ImagePartSchema]);
export type UserPart = z.infer<typeof UserPartSchema>;

/** The output tail of a running tool; streamed apart from the row (Q17). */
export const ToolOutputTailSchema = z.object({
  callId: z.string().min(1),
  text: z.string(),
  droppedLines: z.number().int().min(0),
});
export type ToolOutputTail = z.infer<typeof ToolOutputTailSchema>;
