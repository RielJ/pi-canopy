import { describe, expect, it } from "vitest";
import {
  PutReviewDraftRequestSchema,
  ReviewDraftSchema,
  ReviewStateSchema,
  ReviewViewSchema,
  SendReviewResponseSchema,
} from "../review";
import { DraftReviewCommentSchema } from "../review-comment";

const comment = {
  id: "c1",
  path: "packages/server/src/hosts/session.ts",
  side: "old",
  line: 25,
  endLine: 27,
  quote: "private proc: ChildProcess | undefined;",
  text: "Keep the process handle for the fallback.",
  targetThreadId: "t2",
};

describe("ReviewStateSchema", () => {
  it("parses the three gate states and nothing else", () => {
    expect(ReviewStateSchema.options).toEqual(["not_ready", "ready_for_review", "approved"]);
    expect(ReviewStateSchema.safeParse("reviewed").success).toBe(false);
  });
});

describe("ReviewViewSchema", () => {
  it("parses an approved gate", () => {
    expect(ReviewViewSchema.parse({ state: "approved", approvedAt: 5 }).state).toBe("approved");
  });

  it("rejects an approved gate without a time", () => {
    expect(ReviewViewSchema.safeParse({ state: "approved" }).success).toBe(false);
  });
});

describe("DraftReviewCommentSchema", () => {
  it("parses a range on the old side with its target node", () => {
    expect(DraftReviewCommentSchema.parse(comment).targetThreadId).toBe("t2");
  });

  it("rejects a comment without a target or with a backwards range", () => {
    const { targetThreadId: _t, ...noTarget } = comment;
    expect(DraftReviewCommentSchema.safeParse(noTarget).success).toBe(false);
    expect(DraftReviewCommentSchema.safeParse({ ...comment, endLine: 24 }).success).toBe(false);
  });
});

describe("ReviewDraftSchema and PutReviewDraftRequestSchema", () => {
  it("parses an empty draft and a put with comments", () => {
    expect(ReviewDraftSchema.parse({ comments: [], updatedAt: null }).comments).toEqual([]);
    const put = PutReviewDraftRequestSchema.parse({ requestId: "r1", comments: [comment] });
    expect(put.comments).toHaveLength(1);
  });

  it("rejects a put without a request id and a comment with empty text", () => {
    expect(PutReviewDraftRequestSchema.safeParse({ comments: [] }).success).toBe(false);
    const blank = { requestId: "r1", comments: [{ ...comment, text: "" }] };
    expect(PutReviewDraftRequestSchema.safeParse(blank).success).toBe(false);
  });
});

describe("SendReviewResponseSchema", () => {
  it("parses one batch per target node", () => {
    const sent = {
      batches: [
        { threadId: "t2", commentCount: 2 },
        { threadId: "t3", commentCount: 1 },
      ],
    };
    expect(SendReviewResponseSchema.parse(sent).batches).toHaveLength(2);
  });

  it("rejects a send with no batches", () => {
    expect(SendReviewResponseSchema.safeParse({ batches: [] }).success).toBe(false);
  });
});
