/**
 * Grants: an approval that also covers a tree's later calls of the same tool, so the user is not
 * asked again for each node (`@pi-canopy/shared/threads/approval` `ApprovalGrant`). A grant is
 * keyed by the tree's root and the tool name, and lives in memory: a server restart ends it.
 *
 * `approvalAnswer` reads a grant before the signal, so a covered call never parks, and `run`'s
 * `execute` (which reads the answer again) agrees with its gate.
 */
import { type ApprovalGrant, isGrantableTool } from "@pi-canopy/shared/threads/approval";
import type { GrantCheck } from "./approval-gate";

export const GRANT_15M_MS = 15 * 60 * 1000;

/** What a grant needs of a thread: its root, and whether that root is still live. */
export type GrantThread = {
  readonly rootId: string;
  readonly lifecycle?: string;
  readonly archived?: boolean;
  readonly deletedAt?: number;
};

export type ApprovalGrants = {
  /** Record `grant` for `tool` across the tree of `threadId`. Ignored for a one-off tool. */
  grant(input: { threadId: string; tool: string; grant: ApprovalGrant }): void;
  /** Whether a live grant covers a `tool` call of `threadId`. */
  covers(input: { threadId: string; tool: string }): boolean;
};

export function createApprovalGrants({
  thread,
  now = Date.now,
}: {
  /** The thread doc, read per call; undefined for an unknown thread. */
  thread: (id: string) => GrantThread | undefined;
  now?: () => number;
}): ApprovalGrants {
  /** `${rootId}\0${tool}` to the time the grant ends (`Infinity` until done). */
  const until = new Map<string, number>();
  const keyOf = (threadId: string, tool: string): string | undefined => {
    const rootId = thread(threadId)?.rootId;
    return rootId === undefined ? undefined : `${rootId}\0${tool}`;
  };
  return {
    grant: ({ threadId, tool, grant }) => {
      if (!isGrantableTool(tool)) return;
      const key = keyOf(threadId, tool);
      if (key === undefined) return;
      const end = grant === "15m" ? now() + GRANT_15M_MS : Number.POSITIVE_INFINITY;
      until.set(key, Math.max(end, until.get(key) ?? 0));
    },
    covers: ({ threadId, tool }) => {
      if (!isGrantableTool(tool)) return false;
      const rootId = thread(threadId)?.rootId;
      if (rootId === undefined) return false;
      const key = `${rootId}\0${tool}`;
      const end = until.get(key);
      if (end === undefined) return false;
      const root = thread(rootId);
      // A tree that is done (completed, dropped, archived or deleted) drops its grants for good.
      const done =
        root === undefined ||
        root.lifecycle === "completed" ||
        root.lifecycle === "dropped" ||
        root.archived === true ||
        root.deletedAt !== undefined;
      if (end <= now() || done) {
        until.delete(key);
        return false;
      }
      return true;
    },
  };
}

/** The check `approvalGate` takes for a call of `threadId`; undefined without grants. */
export function grantCheck(
  grants: Pick<ApprovalGrants, "covers"> | undefined,
  threadId: string,
): GrantCheck | undefined {
  return grants === undefined
    ? undefined
    : (request) => grants.covers({ threadId, tool: request.tool });
}
