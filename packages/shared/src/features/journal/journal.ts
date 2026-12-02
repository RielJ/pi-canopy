import { z } from "zod";

/**
 * The tree journal (tree workflow C1): what nodes built and decided, shared across one feature
 * tree. Entries are typed records, never chat: an entry never wakes a node by itself. The server
 * writes most of them (commits, failures, questions, answers) so no model relays them.
 */

/** Every free-text field is capped, so a journal read stays cheap in a brief. */
export const JOURNAL_TEXT_MAX = 400;
/** Paths per entry; a bigger diff is summarized by the first ones. */
export const JOURNAL_PATHS_MAX = 200;

const Text = z.string().trim().min(1).max(JOURNAL_TEXT_MAX);
const Path = z.string().min(1).max(JOURNAL_TEXT_MAX);
const Paths = z.array(Path).max(JOURNAL_PATHS_MAX);

/** Who an ask is about, set by the asker. `product`, `secret` and `permission` go to the user. */
export const ASK_KINDS = ["brief", "code", "product", "secret", "permission"] as const;
export const AskKindSchema = z.enum(ASK_KINDS);
export type AskKind = z.infer<typeof AskKindSchema>;

/** A node id, or one of the two names every node can reach. */
export const AskTargetSchema = z.union([
  z.strictObject({ kind: z.literal("node"), nodeId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("parent") }),
  z.strictObject({ kind: z.literal("you") }),
]);
export type AskTarget = z.infer<typeof AskTargetSchema>;

export const ContractSchema = z.strictObject({
  name: Text,
  path: Path,
  signature: Text,
  version: z.number().int().min(1),
});
export type Contract = z.infer<typeof ContractSchema>;

export const DecisionSchema = z.strictObject({ decision: Text, reason: Text });
export type Decision = z.infer<typeof DecisionSchema>;

/** The structured note a node writes in `finish()` (section 2). */
export const NoteSchema = z.strictObject({
  summary: Text,
  /** Filled in by the server from the diff. */
  filesChanged: Paths,
  /** Filled in by the server: changed files outside the node's `owns`. */
  filesOutsideOwns: Paths,
  contracts: z.array(ContractSchema).max(20),
  decisions: z.array(DecisionSchema).max(20),
  gaps: z.array(Text).max(20),
  verify: Text,
});
export type Note = z.infer<typeof NoteSchema>;

/** Fields every entry has. `id` is chosen by the writer and makes appends idempotent. */
const base = {
  id: z.string().min(1).max(200),
  rootId: z.string().min(1),
  /** The node the entry is about or from; absent for tree-wide entries. */
  nodeId: z.string().min(1).optional(),
  at: z.number().int().nonnegative(),
};

export const JournalEntrySchema = z.discriminatedUnion("type", [
  z.strictObject({ ...base, type: z.literal("note"), note: NoteSchema }),
  z.strictObject({ ...base, type: z.literal("decision"), ...DecisionSchema.shape }),
  z.strictObject({ ...base, type: z.literal("contract"), contract: ContractSchema }),
  z.strictObject({
    ...base,
    type: z.literal("commit"),
    sha: z.string().regex(/^[0-9a-f]{7,64}$/),
    files: Paths,
    summary: Text,
  }),
  z.strictObject({
    ...base,
    type: z.literal("failure"),
    command: Text,
    /** The first error lines of the output. */
    head: Text,
  }),
  z.strictObject({
    ...base,
    type: z.literal("question"),
    askId: z.string().min(1),
    kind: AskKindSchema,
    to: AskTargetSchema,
    text: Text,
  }),
  z.strictObject({
    ...base,
    type: z.literal("answer"),
    askId: z.string().min(1),
    text: Text,
    /** The record the answer quotes (a journal entry id or a path), when it came from one. */
    source: Text.optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("send"),
    to: AskTargetSchema,
    text: Text,
    /**
     * The message also went into the recipient's conversation (steered, woken, or waiting for its
     * next turn), so the journal digest does not list it a second time.
     */
    delivered: z.literal(true).optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("owner-notice"),
    path: Path,
    /** The node that owns `path`. */
    ownerId: z.string().min(1),
    text: Text,
  }),
  z.strictObject({
    ...base,
    type: z.literal("cross-tree"),
    otherRootId: z.string().min(1),
    paths: Paths,
    text: Text,
  }),
]);
export type JournalEntry = z.infer<typeof JournalEntrySchema>;
export type JournalEntryType = JournalEntry["type"];
