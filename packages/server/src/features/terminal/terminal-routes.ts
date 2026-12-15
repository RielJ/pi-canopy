/**
 * The Terminal tab routes: list and create a project's tabs, its History, send, abort and close. The reply
 * streams on the sync `thread` topic `terminal:<tabId>`, not in these responses.
 */
import { zValidator } from "@hono/zod-validator";
import { type AckResponse, apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { TerminalRefusal, type TerminalTabs } from "./terminal-tabs";

const CODE = { 400: "bad_request", 404: "not_found", 409: "conflict" } as const;

/** A refusal as its API error; anything else rethrows to the 500 handler. */
export async function answer<T>(
  work: () => Promise<T>,
  ok: (value: T) => Response,
): Promise<Response> {
  try {
    return ok(await work());
  } catch (error) {
    if (!(error instanceof TerminalRefusal)) throw error;
    return apiErrorResponse({
      status: error.status,
      code: CODE[error.status],
      message: error.message,
    });
  }
}

const ACK: AckResponse = { ok: true };

export function registerTerminalRoutes({
  api,
  tabs,
}: {
  api: Hono<ApiEnv>;
  tabs: () => TerminalTabs;
}): void {
  const list = apiRoutes.listTerminalTabs;
  api.get(
    list.path,
    zValidator("param", list.params, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) => c.json({ tabs: tabs().list(c.req.valid("param").id) }),
  );

  const history = apiRoutes.terminalHistory;
  api.get(
    history.path,
    zValidator("param", history.params, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().history(c.req.valid("param").id),
        (entries) => c.json({ entries }),
      ),
  );

  const create = apiRoutes.createTerminalTab;
  api.post(
    create.path,
    zValidator("param", create.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", create.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().create(c.req.valid("param").id, c.req.valid("json")),
        (tab) => c.json(tab),
      ),
  );

  const send = apiRoutes.sendTerminal;
  api.post(
    send.path,
    zValidator("param", send.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", send.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().send(c.req.valid("param").tabId, c.req.valid("json")),
        () => c.json(ACK),
      ),
  );

  const abort = apiRoutes.abortTerminal;
  api.post(
    abort.path,
    zValidator("param", abort.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", abort.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().abort(c.req.valid("param").tabId),
        () => c.json(ACK),
      ),
  );

  const close = apiRoutes.closeTerminalTab;
  api.post(
    close.path,
    zValidator("param", close.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", close.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().close(c.req.valid("param").tabId, c.req.valid("json").requestId),
        () => c.json(ACK),
      ),
  );
}
