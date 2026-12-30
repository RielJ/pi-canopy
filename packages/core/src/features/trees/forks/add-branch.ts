/**
 * `POST /threads/:id/branches`: the user adds a child with a brief of their own. It is a child like
 * one its parent proposed (`children/propose-children.ts`): it starts when what it depends on is
 * done and the wave has room, and its parent waits for its report.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import {
  type AddBranchRequest,
  type CreatedThreadResponse,
  CreatedThreadResponseSchema,
} from "@pi-canopy/shared/threads/thread-requests";
import { badRequest, conflict, notFound } from "../cards/answer-card";
import { placeFields, planPlaces, pushDown } from "../children/placement";
import type { ChildScheduler } from "../children/scheduler";
import type { RequestReplays } from "../create/request-replays";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";

const ADD_BRANCH_ROUTE = "POST /threads/:id/branches";

export type AddBranch = (args: {
  readonly threadId: ThreadId;
  readonly body: AddBranchRequest;
}) => CreatedThreadResponse;

/** Only a node that runs can wait for a report. */
function checkParent(parent: ThreadRecord): void {
  if (parent.archived) throw conflict("This node is archived. Unarchive it to add a branch.");
  switch (parent.lifecycle) {
    case "active":
      return;
    case "draft":
      throw conflict("This node has not started yet. Start it to add a branch.");
    case "completed":
      throw conflict("This node is done. Reopen it to add a branch.");
    case "dropped":
      throw conflict("This node was removed from its tree.");
    default: {
      const _exhaustive: never = parent.lifecycle;
      return _exhaustive;
    }
  }
}

/** Any node of the tree that was not removed, as for a draft (`thread-edits/patch-thread.ts`). */
function checkDeps(refs: readonly ThreadId[], members: readonly ThreadRecord[]): ThreadId[] {
  const ids = [...new Set(refs)];
  for (const id of ids) {
    const dep = members.find((member) => member.id === id);
    if (dep === undefined) throw badRequest(`dependsOn: no node ${id} in this tree.`);
    if (dep.lifecycle === "dropped") {
      throw badRequest(`dependsOn: "${dep.title}" was removed from its tree.`);
    }
  }
  return ids;
}

export function createAddBranch({
  records,
  replays,
  scheduler,
  now = Date.now,
}: {
  records: ThreadRecords;
  replays: RequestReplays;
  scheduler: Pick<ChildScheduler, "kick">;
  now?: () => number;
}): AddBranch {
  return ({ threadId, body }) => {
    const replay = replays.find({
      route: ADD_BRANCH_ROUTE,
      requestId: body.requestId,
      schema: CreatedThreadResponseSchema,
    });
    if (replay !== undefined) return replay;

    const parent = records.getThread(threadId);
    const tree = parent === undefined ? undefined : records.getTree(parent.treeId);
    if (parent === undefined || tree === undefined) throw notFound(`No thread ${threadId}`);
    if (tree.closed !== null) throw conflict("This tree is closed. Reopen it to add a branch.");
    checkParent(parent);
    const members = records.listThreads({ treeId: tree.id, archived: true });
    const { afterId, beforeId } = body;
    if (afterId != null && beforeId !== undefined) {
      throw badRequest("Give `afterId` or `beforeId`, not both.");
    }
    const above = members.find((member) => member.id === afterId);
    if (afterId != null && above?.parentId !== parent.id) {
      throw badRequest(`afterId: ${afterId} is not a branch of "${parent.title}".`);
    }
    const waits = checkDeps(
      [...(afterId == null ? [] : [afterId]), ...(body.dependsOn ?? [])],
      members,
    );

    const response: CreatedThreadResponse = { threadId: randomUUID() };
    const places = planPlaces({
      members,
      parentId: parent.id,
      nodes: [
        {
          id: response.threadId,
          title: body.title,
          waits,
          ...(afterId === undefined ? {} : { after: afterId }),
          ...(beforeId === undefined ? {} : { before: beforeId }),
        },
      ],
    });
    if (!places.ok) throw conflict(places.error);
    const [place] = places.value;
    if (place === undefined) throw new Error("a new branch got no place");
    records.batch(() => {
      records.createThread({
        ...placeFields(place),
        treeId: tree.id,
        parentId: parent.id,
        kind: "fork",
        title: body.title,
        mode: body.mode,
        role: body.mode,
        lifecycle: "draft",
        brief: body.brief,
        order: members.reduce((max, node) => Math.max(max, node.order + 1), 0),
        createdAt: now(),
      });
      pushDown(records, place);
      replays.save({ route: ADD_BRANCH_ROUTE, requestId: body.requestId, response });
    });
    scheduler.kick(tree.id);
    return response;
  };
}
