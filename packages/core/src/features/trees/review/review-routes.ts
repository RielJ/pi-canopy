/** Review comments over HTTP: the draft of a Changes view, sending it, and Approve. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { threadOf } from "../messages/runnable";
import type { ThreadRecords } from "../records/thread-records";
import type { ReviewDrafts } from "./review-drafts";
import type { ApproveReview } from "./approve-review";
import type { SendReview } from "./send-review";

export function registerReviewRoutes({
  api,
  records,
  drafts,
  sendReview,
  approve,
}: {
  api: Hono<ApiEnv>;
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  drafts: ReviewDrafts;
  sendReview: SendReview;
  approve: ApproveReview;
}): void {
  registerRoute<typeof contractRoutes.getReviewDraft, ApiEnv>(
    api,
    contractRoutes.getReviewDraft,
    ({ params }) => drafts.get(threadOf(records, params.id).id),
  );
  // Replaces the whole draft, so a repeat does no harm and needs no replay.
  registerRoute<typeof contractRoutes.putReviewDraft, ApiEnv>(
    api,
    contractRoutes.putReviewDraft,
    ({ params, body }) => drafts.put(threadOf(records, params.id).id, body.comments),
  );
  registerRoute<typeof contractRoutes.sendReview, ApiEnv>(
    api,
    contractRoutes.sendReview,
    ({ params, body }) => sendReview(params.id, body.requestId),
  );
  registerRoute<typeof contractRoutes.approveReview, ApiEnv>(
    api,
    contractRoutes.approveReview,
    ({ params, body }) => approve(params.id, body.requestId),
  );
}
