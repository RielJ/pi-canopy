/**
 * The branch lifecycle routes: `POST /threads/:id/complete`, `/drop`, `/pull`, and `/reopen`. Each
 * answers 200 `{ ok: true }` for a change or a retried request.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { lifecycleResponse } from "./lifecycle-response";
import type { LifecycleResult, LifecycleService } from "./lifecycle-service";
import type { PullService } from "./pull";

type LifecycleRoutesInput = {
  readonly api: Hono<ApiEnv>;
  /** Completes a thread; waits for the projection itself (`ThreadsFeature.complete`). */
  readonly complete: (input: {
    threadId: string;
    requestId: string;
    summary: string | undefined;
  }) => Promise<LifecycleResult>;
  readonly lifecycle: Pick<LifecycleService, "drop" | "reopen">;
  readonly pull: Pick<PullService, "pull">;
  /** Resolves once the thread projection has its first scan. */
  readonly ready: () => Promise<void>;
};

export function registerLifecycleRoutes(input: LifecycleRoutesInput): void {
  const { api, complete, lifecycle, pull, ready } = input;

  api.post(
    apiRoutes.complete.path,
    zValidator("param", apiRoutes.complete.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.complete.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      return lifecycleResponse(
        await complete({ threadId: id, requestId: body.requestId, summary: body.summary }),
      );
    },
  );

  api.post(
    apiRoutes.drop.path,
    zValidator("param", apiRoutes.drop.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.drop.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await ready();
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      return lifecycleResponse(await lifecycle.drop({ threadId: id, reason: body.reason ?? null }));
    },
  );

  api.post(
    apiRoutes.pull.path,
    zValidator("param", apiRoutes.pull.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.pull.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await ready();
      const { id } = c.req.valid("param");
      const { fromThreadId } = c.req.valid("json");
      return lifecycleResponse(await pull.pull({ threadId: id, fromThreadId }));
    },
  );

  api.post(
    apiRoutes.reopen.path,
    zValidator("param", apiRoutes.reopen.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.reopen.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await ready();
      const { id } = c.req.valid("param");
      const { requestId } = c.req.valid("json");
      return lifecycleResponse(await lifecycle.reopen({ threadId: id, requestId }));
    },
  );
}
