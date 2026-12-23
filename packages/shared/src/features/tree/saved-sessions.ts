import { z } from "zod";
import { ThreadIdSchema, TsSchema } from "../keys";
import { type ContractRoute, ProjectParamsSchema, RequestIdSchema } from "../route";
import { CreateTreeResponseSchema } from "./tree-routes";

/** A History row: a session the harness saved in the project folder, from a terminal too. */
export const SavedSessionViewSchema = z.object({
  /** Opaque to the web: names it in a resume. */
  savedId: z.string().min(1),
  name: z.string().optional(),
  firstMessage: z.string(),
  messageCount: z.number().int().min(0),
  modifiedAt: TsSchema,
  /** Another process writes it now, so a message to it fails until that one ends. */
  isBusy: z.boolean(),
  /** The canopy session that already goes on with it. */
  threadId: ThreadIdSchema.optional(),
});
export type SavedSessionView = z.infer<typeof SavedSessionViewSchema>;

export const SavedSessionsResponseSchema = z.object({ sessions: z.array(SavedSessionViewSchema) });
export type SavedSessionsResponse = z.infer<typeof SavedSessionsResponseSchema>;

export const ResumeSessionRequestSchema = z.object({
  requestId: RequestIdSchema,
  savedId: z.string().min(1),
});
export type ResumeSessionRequest = z.infer<typeof ResumeSessionRequestSchema>;

/** The session an old Terminal tab became; its tree shows it at `/r/:treeId/t/:threadId`. */
export const SessionOfTabResponseSchema = z.object({
  treeId: ThreadIdSchema,
  threadId: ThreadIdSchema,
});
export type SessionOfTabResponse = z.infer<typeof SessionOfTabResponseSchema>;

/** Sessions the harness saved itself (needs the `terminal` capability). */
export const savedSessionRoutes = {
  /** Newest first. */
  listSavedSessions: {
    method: "GET",
    path: "/projects/:id/saved-sessions",
    params: ProjectParamsSchema,
    response: SavedSessionsResponseSchema,
  },
  /** For a link to a Terminal tab from before tabs became sessions. */
  sessionOfTab: {
    method: "GET",
    path: "/terminal/:tabId/session",
    params: z.object({ tabId: z.string().min(1) }),
    response: SessionOfTabResponseSchema,
  },
  /** One saved session makes one tree: resuming it again answers with that tree, unarchived. */
  resumeSession: {
    method: "POST",
    path: "/projects/:id/saved-sessions/resume",
    params: ProjectParamsSchema,
    body: ResumeSessionRequestSchema,
    response: CreateTreeResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
