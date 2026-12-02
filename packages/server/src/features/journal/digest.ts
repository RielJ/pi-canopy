/**
 * Tree workflow C3: the per-turn journal digest. Each later server-sent input to a node (the
 * completion nudge, a gate fix, a parent's answer, a reopen) ends with the journal entries other
 * nodes added since the node's last digest that concern it:
 * - entries whose paths touch its `owns` or its blockers' `owns`;
 * - every `decision` (decisions name no paths, so they may matter to anyone);
 * - its blockers' notes;
 * - owner notices about its `owns`, and `send`s addressed to it.
 *
 * The digest goes at the tail of the input, so the cached prompt prefix stays stable. It is capped
 * at {@link DIGEST_MAX_CHARS}: the newest entries are kept, and the rest are counted in a
 * "use tree_recall" line. The node's own entries are never listed.
 *
 * Taking a digest moves the node's `digestAt` cursor in a commit before the input is sent. A send
 * that then fails loses those lines from the digest only; they stay in `tree_recall`.
 */
import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import { entryPaths, formatEntry, TREE_RECALL_TOOL_NAME } from "@pi-canopy/shared/journal/recall";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { JournalStore } from "./journal-store";

/** The digest's length cap, in characters. */
export const DIGEST_MAX_CHARS = 6_000;

const DIGEST_HEADER = "[Tree journal since your last turn]";

/** Who the digest is for: the node, its `owns`, and its blockers with theirs. */
export type DigestTarget = {
  readonly nodeId: string;
  readonly owns: readonly string[];
  readonly blockers: readonly { readonly id: string; readonly owns: readonly string[] }[];
};

function inside(path: string, owned: string): boolean {
  return path === owned || path.startsWith(`${owned}/`);
}

/** True when `entry`, written by another node, concerns `target`. */
export function concerns(entry: JournalEntry, target: DigestTarget): boolean {
  if (entry.nodeId === target.nodeId) return false;
  const blockerIds = new Set(target.blockers.map((blocker) => blocker.id));
  switch (entry.type) {
    case "decision":
      return true;
    case "note":
      if (entry.nodeId !== undefined && blockerIds.has(entry.nodeId)) return true;
      break;
    case "owner-notice":
      return entry.ownerId === target.nodeId;
    case "send":
      // A delivered send is already in the node's conversation.
      return (
        entry.delivered !== true && entry.to.kind === "node" && entry.to.nodeId === target.nodeId
      );
    case "contract":
    case "commit":
    case "failure":
    case "question":
    case "answer":
    case "cross-tree":
      break;
  }
  const owned = [...target.owns, ...target.blockers.flatMap((blocker) => blocker.owns)];
  return entryPaths(entry).some((path) => owned.some((own) => inside(path, own)));
}

/**
 * The digest text for `entries` (oldest first), or "" when none concern `target`. The newest
 * entries that fit in `maxChars` are listed, oldest first.
 */
export function renderDigest(input: {
  readonly entries: readonly JournalEntry[];
  readonly target: DigestTarget;
  readonly nodeTitle: (id: string) => string;
  readonly maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? DIGEST_MAX_CHARS;
  const matched = input.entries.filter((entry) => concerns(entry, input.target));
  if (matched.length === 0) return "";
  const kept: string[] = [];
  let used = DIGEST_HEADER.length;
  for (let i = matched.length - 1; i >= 0; i -= 1) {
    const entry = matched[i];
    if (entry === undefined) continue;
    const line = `- ${formatEntry(entry, input.nodeTitle)}`;
    if (used + line.length + 1 > maxChars && kept.length > 0) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  const more = matched.length - kept.length;
  const tail = more > 0 ? [`${more} more: use ${TREE_RECALL_TOOL_NAME}.`] : [];
  return [DIGEST_HEADER, ...kept, ...tail].join("\n");
}

/** Appends a digest to an input's text; the text unchanged when the digest is empty. */
export function withDigest(text: string, digest: string): string {
  return digest === "" ? text : `${text}\n\n${digest}`;
}

/** Takes `threadId`'s digest and moves its cursor; "" when nothing new concerns it. */
export type TakeDigest = (threadId: string) => Promise<string>;

export type DigestDeps = {
  readonly store: () => JournalStore | undefined;
  readonly thread: (id: string) => ThreadDoc | undefined;
  /** The `owns` of the plan branch that created a thread; empty for a hand-made thread. */
  readonly ownsOf: (threadId: string) => readonly string[];
  /** Moves the thread's `digestAt` to `at` (never backwards), in a commit. */
  readonly moveCursor: (threadId: string, at: number) => Promise<void>;
  readonly now?: () => number;
};

/** The digest service. A thread with no journal store or no row gets "". */
export function createDigest(deps: DigestDeps): TakeDigest {
  const now = deps.now ?? Date.now;
  return async (threadId) => {
    const store = deps.store();
    const row = deps.thread(threadId);
    if (store === undefined || row === undefined) return "";
    const at = now();
    const since = row.digestAt ?? row.createdAt;
    const entries = (await store.query({ rootId: row.rootId, since })).filter(
      (entry) => entry.at < at,
    );
    const target: DigestTarget = {
      nodeId: threadId,
      owns: deps.ownsOf(threadId),
      blockers: row.dependsOn.map((id) => ({ id, owns: deps.ownsOf(id) })),
    };
    const text = renderDigest({
      entries,
      target,
      nodeTitle: (id) => deps.thread(id)?.title ?? id,
    });
    if (text === "") return "";
    await deps.moveCursor(threadId, at);
    return text;
  };
}
