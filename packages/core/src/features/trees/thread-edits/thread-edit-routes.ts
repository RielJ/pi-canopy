/** The routes that change and delete a node. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { notFound } from "../cards/answer-card";
import type { AckOnce } from "../create/ack-once";
import type { ReadModel } from "../read-model/read-model";
import type { DeleteThread } from "./delete-thread";
import type { MoveThread } from "./move-thread";
import type { PatchThread } from "./patch-thread";

export function registerThreadEditRoutes({
  api,
  once,
  patchThread,
  moveThread,
  deleteThread,
  readModel,
}: {
  api: Hono<ApiEnv>;
  once: AckOnce;
  patchThread: PatchThread;
  moveThread: MoveThread;
  deleteThread: DeleteThread;
  readModel: Pick<ReadModel, "chat">;
}): void {
  /** As it is now, also for a repeated request. */
  const answer = async (id: ThreadId) => {
    const thread = await readModel.chat(id);
    if (thread === undefined) throw notFound(`No thread ${id}`);
    return { thread };
  };
  registerRoute<typeof contractRoutes.patchThread, ApiEnv>(
    api,
    contractRoutes.patchThread,
    async ({ params: { id }, body }) => {
      await once({
        route: "patchThread",
        threadId: id,
        requestId: body.requestId,
        work: () => patchThread(id, body),
      });
      return answer(id);
    },
  );
  registerRoute<typeof contractRoutes.moveThread, ApiEnv>(
    api,
    contractRoutes.moveThread,
    async ({ params: { id }, body }) => {
      await once({
        route: "moveThread",
        threadId: id,
        requestId: body.requestId,
        work: () => moveThread(id, body),
      });
      return answer(id);
    },
  );
  registerRoute<typeof contractRoutes.deleteThread, ApiEnv>(
    api,
    contractRoutes.deleteThread,
    ({ params: { id }, body: { requestId, confirm } }) =>
      once({
        route: "deleteThread",
        threadId: id,
        requestId,
        work: (saveReply) => deleteThread({ threadId: id, confirm, onDeleted: saveReply }),
      }),
  );
}
