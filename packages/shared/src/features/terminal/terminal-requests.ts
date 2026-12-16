import { z } from "zod";
import { RequestIdSchema } from "../route";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "../threads/image-attachment";
import { ModelRefSchema } from "../threads/thread-requests";
import { TerminalTabIdSchema } from "./terminal-tab";

/** Bodies, params and answers of the routes that talk to one Terminal tab. */

/** The longest prompt a tab accepts, in characters. The harness has no limit; this bounds a request. */
export const TERMINAL_TEXT_MAX = 200_000;

/** `:tabId` of a `/terminal/:tabId/…` route. */
export const TerminalTabParamsSchema = z.object({ tabId: TerminalTabIdSchema });
export type TerminalTabParams = z.infer<typeof TerminalTabParamsSchema>;

/**
 * How a message reaches the harness: `prompt` starts a run (the tab must be idle), `steer`
 * interrupts the running turn, `followUp` queues after it.
 */
export const TerminalSendModeSchema = z.enum(["prompt", "steer", "followUp"]);
export type TerminalSendMode = z.infer<typeof TerminalSendModeSchema>;

export const TerminalSendRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    mode: TerminalSendModeSchema.default("prompt"),
    /** Sent as typed; the harness expands `/command` and `/skill:x` itself. */
    text: z.string().max(TERMINAL_TEXT_MAX),
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).default([]),
  })
  .refine((send) => send.text.trim().length > 0 || send.images.length > 0, {
    message: "a message needs text or an image",
    path: ["text"],
  });
export type TerminalSendRequest = z.infer<typeof TerminalSendRequestSchema>;

/** Abort, compact and close carry only the idempotency key. */
export const TerminalActionRequestSchema = z.object({ requestId: RequestIdSchema });
export type TerminalActionRequest = z.infer<typeof TerminalActionRequestSchema>;

export const SetTerminalModelRequestSchema = z.object({
  requestId: RequestIdSchema,
  model: ModelRefSchema,
});
export type SetTerminalModelRequest = z.infer<typeof SetTerminalModelRequestSchema>;

/**
 * Built-ins that the web turns into controls instead of sending as text: `/model` opens the
 * picker, `/new` a tab, `/compact` compacts, `/resume` opens History, `/fork` forks from a message.
 */
export const TerminalControlSchema = z.enum(["model", "new", "compact", "resume", "fork"]);
export type TerminalControl = z.infer<typeof TerminalControlSchema>;

/** One `/` autocomplete row: the harness's own commands, plus the built-ins mapped to controls. */
export const TerminalCommandSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.enum(["harness", "prompt", "skill"]),
    /** Without the slash, e.g. `skill:tdd`. */
    name: z.string().min(1),
    description: z.string().optional(),
  }),
  z.object({
    source: z.literal("builtin"),
    name: z.string().min(1),
    description: z.string().optional(),
    control: TerminalControlSchema,
  }),
]);
export type TerminalCommand = z.infer<typeof TerminalCommandSchema>;

/** The `/` rows for the TUI built-ins, each named after the control it opens. */
export const TERMINAL_BUILTIN_COMMANDS = [
  { source: "builtin", name: "model", control: "model", description: "Pick the model" },
  { source: "builtin", name: "new", control: "new", description: "Open a new tab" },
  { source: "builtin", name: "compact", control: "compact", description: "Compact the context" },
  { source: "builtin", name: "resume", control: "resume", description: "Resume a past session" },
  { source: "builtin", name: "fork", control: "fork", description: "Fork from a message" },
] as const satisfies readonly TerminalCommand[];

export const TerminalCommandsResponseSchema = z.object({
  commands: z.array(TerminalCommandSchema),
});
export type TerminalCommandsResponse = z.infer<typeof TerminalCommandsResponseSchema>;
