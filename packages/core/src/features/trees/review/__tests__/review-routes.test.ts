/** Review drafts and sending them over HTTP, on the fake harness. */
import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import { ThreadIdSchema } from "@pi-canopy/shared/keys";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import { readReviewText } from "../review-text";

let fx: RouteFixture;
beforeEach(async () => {
  fx = await createRouteFixture();
});
afterEach(() => fx.close());

const comment = (target: string, fields: Partial<DraftReviewComment> = {}): DraftReviewComment => ({
  id: `c-${target}`,
  targetThreadId: ThreadIdSchema.parse(target),
  path: "a.ts",
  side: "new",
  line: 1,
  quote: "one",
  text: `For ${target}`,
  ...fields,
});
const save = (id: string, comments: readonly DraftReviewComment[]) =>
  fx.write("PUT", `/threads/${id}/review/draft`, { comments });
const draft = async (id: string) => (await fx.call("GET", `/threads/${id}/review/draft`)).json;
const send = (id: string, body = {}) => fx.write("POST", `/threads/${id}/review/send`, body);
/** The comment texts of each batch the node got. */
const batches = (id: string) =>
  fx.messages(id).flatMap((text) => {
    const read = readReviewText(text);
    return read === undefined ? [] : [read.map((each) => each.text)];
  });

describe("review drafts", () => {
  it("keeps the draft of a node until it is replaced", async () => {
    const head = fx.headId;
    expect(await draft(head)).toEqual({ comments: [], updatedAt: null });
    expect((await save(head, [comment(head)])).status).toBe(200);
    expect(await draft(head)).toMatchObject({ comments: [comment(head)] });
    await save(head, []);
    expect(await draft(head)).toEqual({ comments: [], updatedAt: null });
  });

  it("refuses a comment without words", async () => {
    expect((await save(fx.headId, [comment(fx.headId, { text: " \n" })])).status).toBe(400);
  });
});

describe("send a review", () => {
  it("sends one message, once per requestId, and clears the draft", async () => {
    const head = fx.headId;
    await save(head, [comment(head), comment(head, { id: "two", line: 2, text: "Second" })]);
    const first = await send(head, { requestId: "same" });
    const again = await send(head, { requestId: "same" });
    expect(first).toEqual({
      status: 200,
      json: { batches: [{ threadId: head, commentCount: 2 }] },
    });
    expect(again).toEqual(first);
    await eventually(() => expect(batches(head)).toEqual([[`For ${head}`, "Second"]]));
    expect(await draft(head)).toMatchObject({ comments: [] });
    expect((await send(head)).status).toBe(409);
  });

  it("gives a running node its batch after the turn", async () => {
    const head = fx.headId;
    fx.fake.script([turn(HOLD), turn()]);
    await fx.write("POST", `/threads/${head}/messages`, { text: "Work" });
    await save(head, [comment(head)]);
    expect((await send(head)).status).toBe(200);
    expect(batches(head)).toEqual([]);
    fx.fake.release({ sessionId: fx.session(head).sessionId });
    await eventually(() => expect(batches(head)).toEqual([[`For ${head}`]]));
  });

  it("splits a head's review by node, and wakes a completed one", async () => {
    const head = fx.headId;
    for (const id of ["a", "b"]) {
      fx.child(id);
      await fx.write("POST", `/threads/${id}/start`);
    }
    await eventually(() => expect(fx.messages("b")).not.toEqual([]));
    fx.records.updateThread({ id: fx.thread("a").id, patch: { lifecycle: "completed" } });
    await save(head, [
      comment("a"),
      comment("b"),
      comment("a", { id: "x", line: 7, text: "More" }),
    ]);
    expect((await send(head)).json).toEqual({
      batches: [
        { threadId: "a", commentCount: 2 },
        { threadId: "b", commentCount: 1 },
      ],
    });
    await eventually(() => expect(batches("a")).toEqual([["For a", "More"]]));
    await eventually(() => expect(batches("b")).toEqual([["For b"]]));
    expect(batches(head)).toEqual([]);
    expect(fx.thread("a").lifecycle).toBe("active");
    // It has to report again, so its new work lands.
    expect(fx.messages("a").join("\n")).toContain("Call `report` again");
  });

  it("sends nothing and keeps the draft when one node cannot get its comments", async () => {
    const head = fx.headId;
    fx.child("gone", { lifecycle: "dropped" });
    const comments = [comment(head), comment("gone")];
    await save(head, comments);
    const refused = await send(head);
    expect(refused.status).toBe(409);
    expect(errorOf(refused.json).message).toContain('"gone" cannot get comments');
    expect(await draft(head)).toMatchObject({ comments });
    expect(batches(head)).toEqual([]);
  });
});
