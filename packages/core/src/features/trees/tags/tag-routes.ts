/** `POST /threads/:id/tags/accept` and `/tags/dismiss`. Both answer with the thread's row. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { TagRequest } from "@pi-canopy/shared/threads/thread-requests";
import type { ThreadResponse } from "@pi-canopy/shared/threads/thread-routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { conflict, notFound } from "../cards/answer-card";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords } from "../records/thread-records";
import { acceptTag, dismissTag } from "./tag-edits";

export function registerTagRoutes({
  api,
  records,
  readModel,
}: {
  api: Hono<ApiEnv>;
  records: Pick<ThreadRecords, "getThread" | "updateThread">;
  readModel: Pick<ReadModel, "chat">;
}): void {
  /** A repeated request finds its change made and writes nothing, so no replay is stored. */
  const handler =
    (change: typeof acceptTag) =>
    async (args: { params: { id: ThreadId }; body: TagRequest }): Promise<ThreadResponse> => {
      const { id } = args.params;
      const record = records.getThread(id);
      if (record === undefined) throw notFound(`No thread ${id}`);
      const result = change(record, args.body.tag);
      if (result.kind === "conflict") throw conflict(result.message);
      if (result.kind === "changed") records.updateThread({ id, patch: result.fields });
      const thread = await readModel.chat(id);
      if (thread === undefined) throw notFound(`No thread ${id}`);
      return { thread };
    };
  registerRoute<typeof contractRoutes.acceptTag, ApiEnv>(
    api,
    contractRoutes.acceptTag,
    handler(acceptTag),
  );
  registerRoute<typeof contractRoutes.dismissTag, ApiEnv>(
    api,
    contractRoutes.dismissTag,
    handler(dismissTag),
  );
}
