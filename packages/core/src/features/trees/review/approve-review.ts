/** Approve on a feature root's Changes view (pi-kit RS-3). */
import type { TreeId } from "@pi-canopy/shared/keys";
import { type ReviewView, ReviewViewSchema } from "@pi-canopy/shared/review/review";
import { conflict, notFound } from "../cards/answer-card";
import type { RequestReplays } from "../create/request-replays";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords } from "../records/thread-records";
import type { ReviewApprovals } from "./review-approvals";

export type ApproveReview = (treeId: TreeId, requestId: string) => Promise<ReviewView>;

export function createApproveReview({
  records,
  readModel,
  approvals,
  replays,
}: {
  records: Pick<ThreadRecords, "getTree" | "batch" | "touch">;
  readModel: Pick<ReadModel, "review">;
  approvals: Pick<ReviewApprovals, "save" | "turnCount">;
  replays: RequestReplays;
}): ApproveReview {
  return async (treeId, requestId) => {
    const route = `approveReview:${treeId}`;
    const saved = replays.find({ route, requestId, schema: ReviewViewSchema });
    if (saved !== undefined) return saved;
    if (records.getTree(treeId) === undefined) throw notFound(`No tree ${treeId}`);
    const turns = approvals.turnCount(treeId);
    const review = await readModel.review(treeId);
    if (review === undefined) throw conflict("This tree has nothing to graft, so no approval.");
    if (review.state === "approved") return review;
    if (review.state === "not_ready" || approvals.turnCount(treeId) !== turns) {
      throw conflict("A node is still at work. Approve once every node is done.");
    }
    return records.batch(() => {
      const response: ReviewView = { state: "approved", approvedAt: approvals.save(treeId) };
      replays.save({ route, requestId, response });
      records.touch(treeId);
      return response;
    });
  };
}
