/**
 * `POST /threads/:id/fork`: a new node below the source whose conversation is the source's up to a
 * row. It runs with its own role's prompt and tools, and a build fork in its own worktree.
 *
 * A user's fork has no brief, which tells it from a child its parent proposed: it starts at once,
 * takes no place in the wave, is never reminded to report, and its parent does not wait for it.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import {
  type CreatedThreadResponse,
  CreatedThreadResponseSchema,
  type ForkRequest,
} from "@pi-canopy/shared/threads/thread-requests";
import { ApiRouteError, unsupported } from "@/app/errors";
import type { SessionId } from "@/features/harness/port/ids";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { RequestReplays } from "../create/request-replays";
import type { SentMessages } from "../messages/sent-messages";
import type { ReadFiles } from "../reads/read-files";
import type { ThreadRecord, ThreadRecords, TreeRecord } from "../records/thread-records";
import type { ThreadRole } from "../roles/roles";
import type { NodeFolders } from "../sessions/node-folders";
import {
  type ForkSessionFailure,
  type NodeSessions,
  SESSION_BUSY,
} from "../sessions/node-sessions";
import type { Worktrees } from "../worktrees/worktrees";

export const FORK_ROUTE = "POST /threads/:id/fork";

const conflict = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 409, code: "conflict", message });

const SILENT = "This node has said nothing yet.";
const UNKNOWN_ANCHOR = "anchorKey is not a row of this thread";

const badAnchor = (): ApiRouteError =>
  new ApiRouteError({ status: 400, code: "bad_request", message: UNKNOWN_ANCHOR });

/** The fork's role: what `mode` asks for, else the source's. A lead's fork follows its mode. */
export function forkRole(
  source: Pick<ThreadRecord, "role" | "mode">,
  mode: ForkRequest["mode"],
): Exclude<ThreadRole, "lead"> {
  if (mode !== undefined) return mode === "build" ? "build" : "discuss";
  const kept = source.role === "lead" ? source.mode : source.role;
  return kept === "build" ? "build" : "discuss";
}

function forkError(failure: ForkSessionFailure): ApiRouteError {
  switch (failure.kind) {
    case "unsupported":
      return unsupported({ capability: "fork", message: failure.message });
    case "session_busy":
    case "settings_refused":
      return conflict(failure.message);
    case "unknown_entry":
      return badAnchor();
    case "no_thread":
      return new ApiRouteError({ status: 404, code: "not_found", message: failure.message });
    case "harness_unavailable":
      return new ApiRouteError({ status: 503, code: failure.kind, message: failure.message });
    case "session_gone":
    case "worktree_failed":
      return new ApiRouteError({ status: 500, code: "internal", message: failure.message });
    default: {
      const _exhaustive: never = failure.kind;
      return _exhaustive;
    }
  }
}

export type ForkThread = (args: {
  readonly threadId: ThreadId;
  readonly body: ForkRequest;
}) => Promise<CreatedThreadResponse>;

export function createForkThread({
  records,
  sent,
  reads,
  replays,
  sessions,
  registry,
  folders,
  worktrees,
  now = Date.now,
}: {
  records: ThreadRecords;
  sent: Pick<SentMessages, "copy">;
  reads: Pick<ReadFiles, "copy">;
  replays: RequestReplays;
  sessions: Pick<NodeSessions, "ensureSession" | "forkSession">;
  registry: HarnessRegistry;
  folders: Pick<NodeFolders, "above">;
  worktrees: Pick<Worktrees, "ensure">;
  now?: () => number;
}): ForkThread {
  const running = new Map<string, Promise<CreatedThreadResponse>>();

  /** The source and its tree, or the reason it cannot be forked. */
  function forkable(threadId: ThreadId): { source: ThreadRecord; tree: TreeRecord } {
    const source = records.getThread(threadId);
    const tree = source === undefined ? undefined : records.getTree(source.treeId);
    if (source === undefined || tree === undefined) {
      throw new ApiRouteError({ status: 404, code: "not_found", message: `No thread ${threadId}` });
    }
    if (tree.closed !== null) throw conflict("This tree is closed. Reopen it to fork.");
    if (source.lifecycle === "dropped") throw conflict("This node was removed from its tree.");
    return { source, tree };
  }

  /**
   * `at` is the entry the fork ends with, undefined for the whole transcript; `row` is the row its
   * group's card sits at.
   */
  async function anchorIn(
    source: ThreadRecord,
    anchorKey: string | undefined,
  ): Promise<{ readonly at?: TranscriptEntry; readonly row: string | null }> {
    if (source.sessionId === null) throw conflict(SILENT);
    // Attaches the source: a harness only forks a session it knows.
    const session = await sessions.ensureSession(source.id);
    if (!session.ok) throw forkError(session.error);
    const { harness, sessionId } = session.value;
    const transcript = await harness.transcript({ sessionId });
    const entries = transcript.ok ? transcript.value : [];
    if (!entries.some((entry) => entry.kind === "assistant")) throw conflict(SILENT);
    // Before a worktree is cut; the harness checks both again.
    const activity = await harness.activity({ sessionId });
    if (activity.ok && activity.value.kind === "running") {
      throw forkError(SESSION_BUSY);
    }
    if (anchorKey === undefined) {
      return { row: entries.findLast((entry) => entry.kind !== "usage")?.key ?? null };
    }
    const at = entries.find((entry) => entry.key === anchorKey);
    if (at === undefined) throw badAnchor();
    return { at, row: at.key };
  }

  async function folderFor(args: {
    readonly id: ThreadId;
    readonly role: ThreadRole;
    readonly title: string;
    readonly source: ThreadRecord;
    readonly tree: TreeRecord;
  }): Promise<{ cwd: string; worktreePath: string | null }> {
    const { id, role, title, source, tree } = args;
    const failed = (message: string) => forkError({ kind: "worktree_failed", message });
    const from = await folders.above({ parentId: source.id });
    if (!from.ok) throw failed(from.error);
    if (role !== "build") return { cwd: from.value?.path ?? tree.repo.path, worktreePath: null };
    const folder = await worktrees.ensure({
      threadId: id,
      kind: "edit",
      base: from.value?.branch ?? undefined,
      context: { treeId: tree.id, title, repo: tree.repo },
    });
    if (folder.kind === "failed") throw failed(folder.message);
    return { cwd: folder.path, worktreePath: folder.path };
  }

  async function fork(threadId: ThreadId, body: ForkRequest): Promise<CreatedThreadResponse> {
    const { source, tree } = forkable(threadId);
    const capabilities = registry.capabilities(tree.harness);
    if (capabilities.ok && !capabilities.value.fork.on) {
      throw unsupported({ capability: "fork", message: capabilities.value.fork.reason });
    }
    const { at, row: forkAnchor } = await anchorIn(source, body.anchorKey);
    const id = randomUUID();
    const role = forkRole(source, body.mode);
    const { cwd, worktreePath } = await folderFor({ id, role, title: body.title, source, tree });
    const forked = await sessions.forkSession({
      source: threadId,
      node: { threadId: id, role, isHead: false },
      cwd,
      ...(at === undefined ? {} : { at: at.key }),
    });
    if (!forked.ok) throw forkError(forked.error);
    const { sessionId } = forked.value;
    return save({ id, role, worktreePath, sessionId, forkAnchor, threadId, body });
  }

  function save(args: {
    readonly id: ThreadId;
    readonly role: ThreadRole;
    readonly worktreePath: string | null;
    readonly sessionId: SessionId;
    readonly forkAnchor: string | null;
    readonly threadId: ThreadId;
    readonly body: ForkRequest;
  }): CreatedThreadResponse {
    const { id, role, worktreePath, sessionId, forkAnchor, threadId, body } = args;
    return records.batch(() => {
      // The tree can close while the harness copies the session.
      const { source, tree } = forkable(threadId);
      records.createThread({
        id,
        treeId: tree.id,
        parentId: source.id,
        kind: "fork",
        title: body.title,
        mode: role === "build" ? "build" : "discuss",
        role,
        lifecycle: "active",
        worktreePath,
        sessionId,
        forkAnchor,
        runSettings: source.runSettings,
        createdAt: now(),
      });
      sent.copy({ from: source.id, to: id });
      reads.copy({ from: source.id, to: id });
      const response: CreatedThreadResponse = { threadId: id };
      replays.save({ route: FORK_ROUTE, requestId: body.requestId, response });
      return response;
    });
  }

  return async ({ threadId, body }) => {
    const { requestId } = body;
    const replay = replays.find({
      route: FORK_ROUTE,
      requestId,
      schema: CreatedThreadResponseSchema,
    });
    if (replay !== undefined) return replay;
    // The same request sent twice at once makes one fork.
    const current = running.get(requestId);
    if (current !== undefined) return current;
    const next = fork(threadId, body).finally(() => running.delete(requestId));
    running.set(requestId, next);
    return next;
  };
}
