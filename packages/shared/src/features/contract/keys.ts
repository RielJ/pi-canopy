import { z } from "zod";

/** Epoch milliseconds. */
export const TsSchema = z.number();
export type Ts = z.infer<typeof TsSchema>;

/**
 * A stable id of one row or card. It stays the same across updates, so the web can upsert by it.
 * The server builds it from the harness's own id, prefixed by kind; the web never parses it.
 */
export const KeySchema = z.string().min(1);
export type Key = z.infer<typeof KeySchema>;

/** Sort order of transcript rows. Tail rows (live, queued, failure) sort after every saved row. */
export const SeqSchema = z.number();
export type Seq = z.infer<typeof SeqSchema>;

/** A thread's id, as the web sees it. Never parsed for a harness. */
export const ThreadIdSchema = z.string().min(1);
export type ThreadId = z.infer<typeof ThreadIdSchema>;

/** A tree's id: the id of its root HEAD thread. */
export const TreeIdSchema = z.string().min(1);
export type TreeId = z.infer<typeof TreeIdSchema>;
