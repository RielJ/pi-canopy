/** The routes that share a node's result, and those of a fork group. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { AckOnce } from "../create/ack-once";
import type { PullSummary } from "./pull-summary";

export function registerPullRoutes({
  api,
  once,
  pullSummary,
}: {
  api: Hono<ApiEnv>;
  once: AckOnce;
  pullSummary: PullSummary;
}): void {
  registerRoute<typeof contractRoutes.pull, ApiEnv>(
    api,
    contractRoutes.pull,
    ({ params: { id }, body }) =>
      once({
        route: "pull",
        threadId: id,
        requestId: body.requestId,
        work: () => pullSummary.pull(id, body),
      }),
  );
  registerRoute<typeof contractRoutes.pullForkGroup, ApiEnv>(
    api,
    contractRoutes.pullForkGroup,
    ({ params: { groupId }, body: { requestId } }) =>
      once({
        route: "pullForkGroup",
        threadId: groupId,
        requestId,
        work: () => pullSummary.pullForkGroup(groupId, requestId),
      }),
  );
  registerRoute<typeof contractRoutes.cancelFork, ApiEnv>(
    api,
    contractRoutes.cancelFork,
    ({ params: { groupId }, body: { requestId } }) =>
      once({
        route: "cancelFork",
        threadId: groupId,
        requestId,
        work: () => pullSummary.cancelFork(groupId, requestId),
      }),
  );
}
