/**
 * Branch creation and the fork-group routes (spec §5.4): `POST /threads/:id/fork`, `/side-quest`,
 * `/branches`, `/split`, and `POST /forks/:groupId/cancel` and `/pull`.
 */
import { zValidator } from "@hono/zod-validator";
import { runsOnPi } from "@pi-canopy/shared/engine/tree-engine";
import {
  type AckResponse,
  apiRoutes,
  type CreatedThreadResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { lifecycleResponse } from "../lifecycle/lifecycle-response";
import type { LifecycleService } from "../lifecycle/lifecycle-service";
import type { PullService } from "../lifecycle/pull";
import type { BranchResult, BranchService } from "./branches";
import type { PiForks } from "./pi-forks";
import type { SplitService } from "./split";

type ForkRoutesInput = {
  readonly api: Hono<ApiEnv>;
  readonly branches: BranchService;
  readonly lifecycle: Pick<LifecycleService, "cancelFork">;
  readonly pull: Pick<PullService, "pullGroup">;
  readonly split: SplitService;
  /** Fork for pi nodes (`pt_` ids), read per request. Unwired: a pi id is not found. */
  readonly piForks?: () => PiForks | undefined;
  /** Resolves once the thread projection has its first scan. */
  readonly ready: () => Promise<void>;
};

/** A branch-creating result as a response: 201 for a new thread, 200 for a retried request. */
function branchResponse(result: BranchResult): Response {
  switch (result.kind) {
    case "created":
    case "existing":
      return Response.json({ threadId: result.threadId } satisfies CreatedThreadResponse, {
        status: result.kind === "created" ? 201 : 200,
      });
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
    case "conflict":
      return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
    case "bad_request":
      return apiErrorResponse({ status: 400, code: "bad_request", message: result.message });
    case "cycle":
      return apiErrorResponse({ status: 400, code: "cycle", message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

const missingPiForks: PiForks = {
  fork: async () => ({ kind: "not_found", message: "Unknown thread." }),
};

export function registerForkRoutes(input: ForkRoutesInput): void {
  const { api, branches, lifecycle, pull, split, ready, piForks } = input;

  api.post(
    apiRoutes.fork.path,
    zValidator("param", apiRoutes.fork.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.fork.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const forks = runsOnPi(id) ? (piForks?.() ?? missingPiForks) : branches;
      return branchResponse(
        await forks.fork({
          parentId: id,
          requestId: body.requestId,
          title: body.title,
          ...(body.anchorEntryId === undefined ? {} : { anchorEntryId: body.anchorEntryId }),
          ...(body.execution === undefined ? {} : { execution: body.execution }),
          ...(body.mode === undefined ? {} : { mode: body.mode }),
        }),
      );
    },
  );

  api.post(
    apiRoutes.sideQuest.path,
    zValidator("param", apiRoutes.sideQuest.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.sideQuest.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      return branchResponse(
        await branches.sideQuest({
          parentId: id,
          requestId: body.requestId,
          title: body.title,
          ...(body.instruction === undefined ? {} : { instruction: body.instruction }),
          ...(body.mode === undefined ? {} : { mode: body.mode }),
        }),
      );
    },
  );

  api.post(
    apiRoutes.addBranch.path,
    zValidator("param", apiRoutes.addBranch.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.addBranch.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      return branchResponse(
        await branches.addBranch({
          parentId: id,
          requestId: body.requestId,
          title: body.title,
          brief: body.brief,
          mode: body.mode,
          ...(body.dependsOn === undefined ? {} : { dependsOn: body.dependsOn }),
          ...(body.execution === undefined ? {} : { execution: body.execution }),
        }),
      );
    },
  );

  api.post(
    apiRoutes.cancelFork.path,
    zValidator("param", apiRoutes.cancelFork.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.cancelFork.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await ready();
      const { groupId } = c.req.valid("param");
      return lifecycleResponse(await lifecycle.cancelFork({ groupId }));
    },
  );

  api.post(
    apiRoutes.pullForkGroup.path,
    zValidator("param", apiRoutes.pullForkGroup.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.pullForkGroup.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await ready();
      const { groupId } = c.req.valid("param");
      return lifecycleResponse(await pull.pullGroup({ groupId }));
    },
  );

  api.post(
    apiRoutes.split.path,
    zValidator("param", apiRoutes.split.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.split.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      await ready();
      const { id } = c.req.valid("param");
      const result = await split.split({ threadId: id, ...c.req.valid("json") });
      switch (result.kind) {
        case "accepted":
        case "replayed":
          return c.json({ ok: true } satisfies AckResponse);
        case "not_found":
          return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
        case "bad_request":
          return apiErrorResponse({ status: 400, code: "bad_request", message: result.message });
        case "conflict":
          return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    },
  );
}
