/**
 * The Terminal tab's web ↔ server contract (option1-rewrite.md, "Terminal tab"): plain pi sessions
 * per project, outside every tree and the graph. Each tab is one session file in pi's own session
 * folder for the tab's cwd, so a session started by `pi` in a terminal shows up in History and the
 * other way round.
 */
import { z } from "zod";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "../api/image-attachment";
import { RequestIdSchema } from "../api/request-id";
import { ProjectIdSchema } from "../projects/project";
import { ModelRefSchema, ThinkingLevelSchema } from "../threads/run-settings";

/** Server-made tab ids: `tt_` plus a `randomUUID()`. */
export const TerminalTabIdSchema = z
  .string()
  .regex(/^tt_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
export type TerminalTabId = z.infer<typeof TerminalTabIdSchema>;

/** The view doc holding the open cards a tab's session waits on: `{ cards: Card[] }`. */
export const TERMINAL_CARDS_DOC = "canopy.cards";

/** The longest prompt a tab accepts, in characters. pi itself has no limit; this bounds a request. */
export const TERMINAL_TEXT_MAX = 200_000;

export const TerminalSessionStatusSchema = z.enum([
  "opening",
  "idle",
  "running",
  "waiting",
  "closed",
  "error",
]);
export type TerminalSessionStatus = z.infer<typeof TerminalSessionStatusSchema>;

/**
 * Who else writes a session file: a `pi` in a terminal (found by its process; pi takes no lock) or
 * another canopy server's host (its lock file). Mirrors the host protocol's `SessionHolder`.
 */
export const TerminalSessionHolderSchema = z.discriminatedUnion("by", [
  z.object({ by: z.literal("pi"), pid: z.int().positive() }),
  z.object({ by: z.literal("canopy") }),
]);
export type TerminalSessionHolder = z.infer<typeof TerminalSessionHolderSchema>;

export const TerminalTabSchema = z.object({
  id: TerminalTabIdSchema,
  projectId: ProjectIdSchema,
  /** Fixed for the tab's life; shown in the header. */
  cwd: z.string().min(1),
  /** pi's session name, else the first message, else "New tab". */
  title: z.string(),
  /** The session file, once pi has written one (after the first message). */
  sessionFile: z.string().min(1).optional(),
  status: TerminalSessionStatusSchema,
  model: ModelRefSchema.optional(),
  thinking: ThinkingLevelSchema.optional(),
  /**
   * Set when another writer had the session file as the tab opened it: the tab shows the
   * transcript from the file and offers "Fork into new tab" instead of a composer.
   */
  readOnly: z.object({ holder: TerminalSessionHolderSchema }).optional(),
  createdAt: z.int(),
  lastActiveAt: z.int(),
});
export type TerminalTab = z.infer<typeof TerminalTabSchema>;

export const ListTerminalTabsResponseSchema = z.object({ tabs: z.array(TerminalTabSchema) });

/** Open a new tab, or resume a session file from History in one. */
export const CreateTerminalTabRequestSchema = z.object({
  requestId: RequestIdSchema,
  /** A session file from History. Absent: a new session. */
  resumeFile: z.string().min(1).optional(),
  /**
   * Copy `resumeFile` into a new session and open that instead ("Fork into new tab"). The copy
   * only reads the file, so it works while another writer has it.
   */
  fork: z.boolean().default(false),
});
export type CreateTerminalTabRequest = z.infer<typeof CreateTerminalTabRequestSchema>;

/**
 * How a message reaches pi: `prompt` starts a run (the tab must be idle), `steer` interrupts the
 * running turn, `followUp` queues after it.
 */
export const TerminalSendModeSchema = z.enum(["prompt", "steer", "followUp"]);
export type TerminalSendMode = z.infer<typeof TerminalSendModeSchema>;

export const TerminalSendRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    mode: TerminalSendModeSchema.default("prompt"),
    /** Sent as typed; pi expands `/command` and `/skill:x` itself. */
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
export const SetTerminalThinkingRequestSchema = z.object({
  requestId: RequestIdSchema,
  level: ThinkingLevelSchema,
});

/**
 * TUI built-ins that the web turns into controls instead of sending as text: `/model` opens the
 * picker, `/new` a tab, `/compact` compacts, `/resume` opens History, `/fork` forks from a message.
 */
export const TerminalControlSchema = z.enum(["model", "new", "compact", "resume", "fork"]);
export type TerminalControl = z.infer<typeof TerminalControlSchema>;

/** One `/` autocomplete row: pi's `get_commands` entries, plus the built-ins mapped to controls. */
export const TerminalCommandSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.enum(["extension", "prompt", "skill"]),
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

export const TerminalCommandsResponseSchema = z.object({
  commands: z.array(TerminalCommandSchema),
});

/** The `/` rows for the TUI built-ins, each named after the control it opens. */
export const TERMINAL_BUILTIN_COMMANDS = [
  { source: "builtin", name: "model", control: "model", description: "Pick the model" },
  { source: "builtin", name: "new", control: "new", description: "Open a new tab" },
  { source: "builtin", name: "compact", control: "compact", description: "Compact the context" },
  { source: "builtin", name: "resume", control: "resume", description: "Resume a past session" },
  { source: "builtin", name: "fork", control: "fork", description: "Fork from a message" },
] as const satisfies readonly TerminalCommand[];

export const TerminalModelSchema = ModelRefSchema.extend({
  name: z.string().optional(),
  /** Whether the thinking picker applies. */
  reasoning: z.boolean(),
  contextWindow: z.int().positive().optional(),
  /** The levels the model supports; `["off"]` without reasoning. */
  thinkingLevels: z.array(ThinkingLevelSchema).min(1),
});
export type TerminalModel = z.infer<typeof TerminalModelSchema>;

export const TerminalModelsResponseSchema = z.object({ models: z.array(TerminalModelSchema) });

/** A History row: one session file in pi's folder for the project's cwd. */
export const TerminalHistoryEntrySchema = z.object({
  file: z.string().min(1),
  name: z.string().optional(),
  firstMessage: z.string(),
  messageCount: z.int().nonnegative(),
  /** ISO 8601. */
  modifiedAt: z.string(),
  /** Another writer has the file; opening it gives a read-only tab. */
  busy: TerminalSessionHolderSchema.optional(),
  /** The open tab showing this file, if any, so History can switch to it instead. */
  openTabId: TerminalTabIdSchema.optional(),
});
export type TerminalHistoryEntry = z.infer<typeof TerminalHistoryEntrySchema>;

export const TerminalHistoryResponseSchema = z.object({
  entries: z.array(TerminalHistoryEntrySchema),
});

export const TerminalTabParamsSchema = z.object({ tabId: TerminalTabIdSchema });

/**
 * A tab's transcript streams on the sync `thread` topic under this id, so the chat page reads a
 * Terminal tab the way it reads a tree thread.
 */
const TERMINAL_THREAD_PREFIX = "terminal:";

export function terminalThreadId(tabId: TerminalTabId): string {
  return `${TERMINAL_THREAD_PREFIX}${tabId}`;
}

/** The tab id of a `terminal:` thread id; undefined for any other id. */
export function tabIdOfThread(threadId: string): TerminalTabId | undefined {
  if (!threadId.startsWith(TERMINAL_THREAD_PREFIX)) return undefined;
  const parsed = TerminalTabIdSchema.safeParse(threadId.slice(TERMINAL_THREAD_PREFIX.length));
  return parsed.success ? parsed.data : undefined;
}
