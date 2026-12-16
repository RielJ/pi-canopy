import type { ContractRoute } from "../route";
import { RequestOnlySchema, ThreadParamsSchema } from "../route";
import {
  PutReviewDraftRequestSchema,
  ReviewDraftSchema,
  ReviewViewSchema,
  SendReviewResponseSchema,
} from "./review";

/** Review comments, their delivery, and the feature root's approval (pi-kit RV-4 to RV-9, RS). */
export const reviewRoutes = {
  getReviewDraft: {
    method: "GET",
    path: "/threads/:id/review/draft",
    params: ThreadParamsSchema,
    response: ReviewDraftSchema,
    deferred: true,
  },
  putReviewDraft: {
    method: "PUT",
    path: "/threads/:id/review/draft",
    params: ThreadParamsSchema,
    body: PutReviewDraftRequestSchema,
    response: ReviewDraftSchema,
    deferred: true,
  },
  /**
   * Sends the draft as one batch per target node and clears it. A running node gets it as a
   * queued follow-up; a settled node is reopened (RV-9). 409 `conflict` for an empty draft.
   */
  sendReview: {
    method: "POST",
    path: "/threads/:id/review/send",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: SendReviewResponseSchema,
    deferred: true,
  },
  /**
   * `:id` is a feature root. 409 `conflict` unless its review state is `ready_for_review`, which
   * includes a tree that cannot graft (it has no review state). Answers the `approved` view.
   */
  approveReview: {
    method: "POST",
    path: "/roots/:id/review/approve",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: ReviewViewSchema,
    deferred: true,
  },
} as const satisfies Record<string, ContractRoute>;
