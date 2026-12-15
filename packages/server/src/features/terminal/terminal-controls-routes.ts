/**
 * The Terminal header's routes: the `/` command list, the model list, the model and thinking
 * pickers, and compaction. Each opens the tab's session first when it is not open.
 */
import { zValidator } from "@hono/zod-validator";
import { type AckResponse, apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { answer } from "./terminal-routes";
import type { TerminalTabs } from "./terminal-tabs";

const ACK: AckResponse = { ok: true };

export function registerTerminalControlRoutes({
  api,
  tabs,
}: {
  api: Hono<ApiEnv>;
  tabs: () => TerminalTabs;
}): void {
  const commands = apiRoutes.terminalCommands;
  api.get(
    commands.path,
    zValidator("param", commands.params, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().commands(c.req.valid("param").tabId),
        (list) => c.json({ commands: list }),
      ),
  );

  const models = apiRoutes.terminalModels;
  api.get(
    models.path,
    zValidator("param", models.params, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().models(c.req.valid("param").tabId),
        (list) => c.json({ models: list }),
      ),
  );

  const setModel = apiRoutes.setTerminalModel;
  api.post(
    setModel.path,
    zValidator("param", setModel.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", setModel.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().setModel(c.req.valid("param").tabId, c.req.valid("json").model),
        (tab) => c.json(tab),
      ),
  );

  const setThinking = apiRoutes.setTerminalThinking;
  api.post(
    setThinking.path,
    zValidator("param", setThinking.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", setThinking.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().setThinking(c.req.valid("param").tabId, c.req.valid("json").level),
        (tab) => c.json(tab),
      ),
  );

  const compact = apiRoutes.compactTerminal;
  api.post(
    compact.path,
    zValidator("param", compact.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", compact.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      answer(
        () => tabs().compact(c.req.valid("param").tabId, c.req.valid("json").requestId),
        () => c.json(ACK),
      ),
  );
}
