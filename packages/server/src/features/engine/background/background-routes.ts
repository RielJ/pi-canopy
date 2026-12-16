/**
 * Background run routes (S42b): a thread's runs for the card, and a member's prompt or output for
 * the peek overlay. A pi node's runs are under its id; a Terminal tab's under `terminal:<tabId>`.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import { tabIdOfThread } from "@pi-canopy/shared/terminal/terminal-api";
import type { Hono } from "hono";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { BackgroundRuns } from "./background-runs";
import { readMemberFile } from "./run-view";

/** The host session key a thread's runs are filed under. */
export function sessionKeyOfThread(threadId: string): string {
  return tabIdOfThread(threadId) ?? threadId;
}

export function registerBackgroundRoutes({
  api,
  background,
}: {
  api: Hono<ApiEnv>;
  background: () => BackgroundRuns;
}) {
  const list = apiRoutes.listBackgroundRuns;
  api.get(
    list.path,
    zValidator("param", list.params, (r) => (r.success ? undefined : badRequest(r.error))),
    async (c) =>
      c.json({ runs: await background().views(sessionKeyOfThread(c.req.valid("param").id)) }),
  );

  const file = apiRoutes.backgroundMemberFile;
  api.get(
    file.path,
    zValidator("param", file.params, (r) => (r.success ? undefined : badRequest(r.error))),
    async (c) => {
      const params = c.req.valid("param");
      const found = await background().member(
        sessionKeyOfThread(params.id),
        params.runId,
        params.key,
      );
      if (found === undefined) {
        return apiErrorResponse({
          status: 404,
          code: "not_found",
          message: `No member ${params.key} in run ${params.runId}.`,
        });
      }
      return c.json(await readMemberFile(found.entry, found.member, params.file));
    },
  );
}
