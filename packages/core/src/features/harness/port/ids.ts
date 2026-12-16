import { z } from "zod";

/**
 * Ids the port hands across. Each one is branded so a session id cannot be passed where a turn id
 * belongs. A brand comes only from a schema parse, never from `as`.
 */

/** The harness's own id for a node session. Core persists it to re-attach after a restart. */
export const SessionIdSchema = z.string().min(1).brand("HarnessSessionId");
export type SessionId = z.infer<typeof SessionIdSchema>;

/** Core's id for one delivery. A delivery with a known id is not applied again. */
export const RequestIdSchema = z.string().min(1).brand("HarnessRequestId");
export type RequestId = z.infer<typeof RequestIdSchema>;

/** One turn of a session: from the message that starts it to the turn's end. */
export const TurnIdSchema = z.string().min(1).brand("HarnessTurnId");
export type TurnId = z.infer<typeof TurnIdSchema>;

/**
 * One assistant message within a turn. A turn has one or more replies (reply, tool calls, reply,
 * …). Core names the live row `live:<replyId>` until the saved entry exists.
 */
export const ReplyIdSchema = z.string().min(1).brand("HarnessReplyId");
export type ReplyId = z.infer<typeof ReplyIdSchema>;

/** A transcript entry's key. Stable across reads and across re-attach (TR-2). */
export const EntryKeySchema = z.string().min(1).brand("HarnessEntryKey");
export type EntryKey = z.infer<typeof EntryKeySchema>;

/** An ask the harness raised with its own ask tool or dialog (`nativeAsks`). */
export const AskIdSchema = z.string().min(1).brand("HarnessAskId");
export type AskId = z.infer<typeof AskIdSchema>;

/** One unit of background work (a subagent, a background shell) the harness reports (NS-1). */
export const BackgroundRunIdSchema = z.string().min(1).brand("HarnessBackgroundRunId");
export type BackgroundRunId = z.infer<typeof BackgroundRunIdSchema>;
