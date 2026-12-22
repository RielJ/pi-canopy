/**
 * The user changes a node: its title, tags, settings, mode, what it waits for, or whether it is
 * archived. All fields of one request are checked first and written together, or none is.
 *
 * - `dependsOn` only gates the start, so only a draft takes it, and only between siblings, as for
 *   the lead's own tools (`children/edit-tools.ts`).
 * - A draft takes any mode. A started discuss child goes to build by moving into a worktree of its
 *   own when its turn ends (`editing/start-editing.ts`), and shows the new mode from then on. The
 *   head moves during the request, so it must be idle, and hears of it with its next message.
 * - A new model or thinking level is saved, then tried on the session the node has. One the harness
 *   refuses stays saved and is applied again before the next turn, which fails with the reason when
 *   it is refused again (`sessions/node-sessions.ts`). Extra instructions are part of the system
 *   prompt, so they apply from the node's next session.
 * - Archiving stops the node's turn, and canopy sends it nothing while it is archived.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type {
  PatchThreadRequest,
  RunSettingsPatch,
} from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import { badRequest, conflict, notFound } from "../cards/answer-card";
import { siblingDeps } from "../children/edit-tools";
import type { ChildScheduler } from "../children/scheduler";
import { readSubtree } from "../children/subtree";
import { moveError } from "../editing/move-error";
import type { Editing } from "../editing/start-editing";
import { type RunSettings, RunSettingsSchema } from "../records/run-settings";
import type { ThreadPatch, ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import { editTags } from "../tags/tag-edits";
import type { WorktreeCleanup } from "../worktrees/cleanup";

export type PatchThread = (threadId: ThreadId, body: PatchThreadRequest) => Promise<void>;

/** The settings with the patch on top: `null` clears a field, an absent one stays. */
export function mergeSettings(current: RunSettings, patch: RunSettingsPatch): RunSettings {
  const set = Object.entries({ ...current, ...patch }).filter(([, value]) => value != null);
  return RunSettingsSchema.parse(Object.fromEntries(set));
}

type Checked = {
  readonly thread: ThreadRecord;
  readonly patch: ThreadPatch;
  /** The node moves into a worktree of its own. */
  readonly isMove: boolean;
  /** Its session takes the new model or thinking level. */
  readonly isLive: boolean;
};

export function createPatchThread({
  records,
  outbox,
  sessions,
  scheduler,
  editing,
  cleanup,
  log,
}: {
  records: ThreadRecords;
  outbox: Pick<NodeOutbox, "between">;
  sessions: Pick<NodeSessions, "applySettings" | "stopRun">;
  scheduler: Pick<ChildScheduler, "kick" | "wentQuiet">;
  editing: Pick<Editing, "moveNow" | "refusal" | "request">;
  cleanup: Pick<WorktreeCleanup, "whileIdle">;
  log: Logger;
}): PatchThread {
  const isClosed = ({ treeId }: ThreadRecord): boolean => records.getTree(treeId)?.closed !== null;

  function dependsOnOf(thread: ThreadRecord, refs: readonly ThreadId[]): readonly ThreadId[] {
    if (thread.lifecycle !== "draft") {
      throw conflict("This node has already started; what it waits for only holds up the start.");
    }
    // The tree's id is its head's id, and the user edits as the head does.
    const tree = readSubtree({ records, editorId: thread.treeId });
    if (!tree.ok) throw badRequest(tree.error);
    const ids = [...new Set(refs)];
    const unknown = ids.find((id) => !tree.value.members.some((member) => member.id === id));
    if (unknown !== undefined) throw badRequest(`dependsOn: no node ${unknown} in this tree.`);
    const deps = siblingDeps({ tree: tree.value, target: thread }, ids);
    if (deps.ok) return deps.value;
    const isCycle = ids.some((id) => tree.value.waitsOn(id, thread.id));
    throw isCycle
      ? new ApiRouteError({ status: 400, code: "cycle", message: deps.error })
      : badRequest(deps.error);
  }

  /** Whether the new mode needs a move. Throws when the node cannot take it. */
  function needsMove(thread: ThreadRecord, mode: ThreadRecord["mode"]): boolean {
    if (mode === thread.mode || thread.lifecycle === "draft") return false;
    if (mode === "discuss") {
      throw conflict("This node already builds in its own worktree; it cannot go back to discuss.");
    }
    const refusal = editing.refusal(thread.id);
    if (refusal === undefined) return true;
    throw moveError(refusal);
  }

  function check(threadId: ThreadId, body: PatchThreadRequest): Checked {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    const { title, tags, archived, dependsOn, mode, settings } = body;
    if ((dependsOn !== undefined || mode !== undefined) && isClosed(thread)) {
      throw conflict("This tree is closed. Reopen it first.");
    }
    const isMove = mode !== undefined && needsMove(thread, mode);
    const isSessionChange = settings?.model !== undefined || settings?.thinkingLevel !== undefined;
    if (isSessionChange && thread.archived && thread.sessionId !== null) {
      throw conflict("This node is archived. Unarchive it to change its model.");
    }
    const patch: ThreadPatch = {
      ...(title === undefined ? {} : { title }),
      ...(tags === undefined ? {} : editTags(thread, tags)),
      ...(archived === undefined ? {} : { archived }),
      ...(dependsOn === undefined ? {} : { dependsOn: dependsOnOf(thread, dependsOn) }),
      ...(settings === undefined
        ? {}
        : { runSettings: mergeSettings(thread.runSettings, settings) }),
      ...(mode === undefined || mode === thread.mode || isMove
        ? {}
        : {
            mode,
            // A lead leads in either mode.
            ...(thread.role === "lead" ? {} : { role: mode }),
            // Only a build node owns paths.
            ...(mode === "discuss" ? { owns: [] } : {}),
          }),
    };
    // Opening a done node's session would bring its worktree back; it takes the settings when a
    // message makes it active again.
    const isLive = isSessionChange && thread.lifecycle === "active";
    return { thread, patch, isMove, isLive };
  }

  /** The settings are saved: when the session does not take them now, its next turn tries again. */
  async function tryLiveSession(threadId: ThreadId): Promise<void> {
    try {
      const applied = await sessions.applySettings(threadId);
      if (applied.ok) return;
      log.warn({ threadId, problem: applied.error }, "a session did not take its new settings");
    } catch (err) {
      log.warn({ err, threadId }, "a session did not take its new settings");
    }
  }

  return async (threadId, body) => {
    const { thread, isLive, isMove } = check(threadId, body);
    const { treeId } = thread;
    const isHeadMove = isMove && thread.parentId === null;

    const write = (): void => {
      // Again: the node can change while this request waited.
      const now = check(threadId, body);
      records.batch(() => {
        records.updateThread({ id: threadId, patch: now.patch });
        if (thread.parentId === null && body.title !== undefined) {
          records.updateTree({ id: treeId, patch: { title: body.title } });
        }
        if (now.isMove) editing.request(threadId);
      });
    };
    const save = async (): Promise<void> => {
      // A check that already runs would still remove the folder of an archived node.
      if (body.archived === false) await cleanup.whileIdle([threadId], write);
      else write();
    };

    if (isLive || isHeadMove || body.archived === true) {
      // Not while the node moves to another session, or a message is on its way to it.
      await outbox.between(treeId, async () => {
        // First: when it fails, no other field is written.
        if (isHeadMove && check(threadId, body).isMove) {
          const moved = await editing.moveNow(threadId);
          if (!moved.ok) throw moveError(moved.error);
        }
        await save();
        if (isLive) await tryLiveSession(threadId);
        if (body.archived === true) await sessions.stopRun(threadId);
      });
    } else {
      await save();
    }
    if (body.dependsOn !== undefined) scheduler.kick(treeId);
    // An idle node has no turn end to move it.
    if (isMove && !isHeadMove) scheduler.wentQuiet(threadId);
  };
}
