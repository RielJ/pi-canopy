import { z } from "zod";
import { HarnessIdSchema } from "../harness";
import { ProjectIdSchema, TsSchema } from "../keys";
import { ModelRefSchema } from "../threads/thread-requests";

/** Server-made tab id. Opaque to the web. */
export const TerminalTabIdSchema = z.string().min(1);
export type TerminalTabId = z.infer<typeof TerminalTabIdSchema>;

/**
 * A tab's transcript streams on the sync `thread` topic under this id, so the chat page reads a
 * Terminal tab the way it reads a tree thread.
 */
export function terminalThreadId(tabId: TerminalTabId): string {
  return `terminal:${tabId}`;
}

export const TerminalSessionStatusSchema = z.enum([
  "opening",
  "idle",
  "running",
  "waiting",
  "closed",
  "error",
]);
export type TerminalSessionStatus = z.infer<typeof TerminalSessionStatusSchema>;

/** Who else writes the session: another process of the harness, or another canopy server. */
export const TerminalSessionHolderSchema = z.discriminatedUnion("by", [
  z.object({ by: z.literal("harness"), pid: z.number().int().positive() }),
  z.object({ by: z.literal("canopy") }),
]);
export type TerminalSessionHolder = z.infer<typeof TerminalSessionHolderSchema>;

/** A terminal tab. The page needs the `terminal` capability. */
export const TerminalTabSchema = z.object({
  id: TerminalTabIdSchema,
  projectId: ProjectIdSchema,
  harness: HarnessIdSchema,
  cwd: z.string().min(1),
  title: z.string(),
  /** Opaque to the web: how the harness resumes this session. Absent before the first message. */
  resumeId: z.string().min(1).optional(),
  status: TerminalSessionStatusSchema,
  model: ModelRefSchema.optional(),
  /** The harness's own level name. */
  thinking: z.string().min(1).optional(),
  readOnly: z.object({ holder: TerminalSessionHolderSchema }).optional(),
  createdAt: TsSchema,
  lastActiveAt: TsSchema,
});
export type TerminalTab = z.infer<typeof TerminalTabSchema>;

export const ListTerminalTabsResponseSchema = z.object({ tabs: z.array(TerminalTabSchema) });
export type ListTerminalTabsResponse = z.infer<typeof ListTerminalTabsResponseSchema>;

/** Open a new tab, or resume a History entry in one. */
export const CreateTerminalTabRequestSchema = z.object({
  requestId: z.string().min(1),
  /** A History entry's `resumeId`. Absent: a new session. */
  resumeId: z.string().min(1).optional(),
  /** Copy the session into a new one and open that ("Fork into new tab"). */
  fork: z.boolean().default(false),
});
export type CreateTerminalTabRequest = z.infer<typeof CreateTerminalTabRequestSchema>;

/** The levels come from `ModelOption.thinkingLevels` of the tab's harness. */
export const SetTerminalThinkingRequestSchema = z.object({
  requestId: z.string().min(1),
  level: z.string().min(1),
});
export type SetTerminalThinkingRequest = z.infer<typeof SetTerminalThinkingRequestSchema>;

/** A History row: one saved session of the project's cwd. */
export const TerminalHistoryEntrySchema = z.object({
  resumeId: z.string().min(1),
  name: z.string().optional(),
  firstMessage: z.string(),
  messageCount: z.number().int().min(0),
  modifiedAt: TsSchema,
  /** Another writer has it; opening it gives a read-only tab. */
  busy: TerminalSessionHolderSchema.optional(),
  openTabId: TerminalTabIdSchema.optional(),
});
export type TerminalHistoryEntry = z.infer<typeof TerminalHistoryEntrySchema>;

export const TerminalHistoryResponseSchema = z.object({
  entries: z.array(TerminalHistoryEntrySchema),
});
export type TerminalHistoryResponse = z.infer<typeof TerminalHistoryResponseSchema>;
