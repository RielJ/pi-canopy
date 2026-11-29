import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { stopAction, waitsOnSomeone } from "./stop-nudge";

function doc(
  fields: Partial<ThreadDoc> = {},
  build: Partial<NonNullable<ThreadDoc["build"]>> = {},
) {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Parser",
    rootId: "root",
    parentId: "root",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    planId: "p1",
    build: {
      branch: "canopy/parser",
      worktree: "/w",
      startSha: "abc",
      requestId: "launch-1",
      ...build,
    },
    ...fields,
  });
}

const idle = false;

describe("stopAction (K2)", () => {
  it("nudges a plan node whose launch stopped without finish", () => {
    expect(stopAction({ role: "feature_build", doc: doc(), waiting: idle })).toBe("nudge");
  });

  it("nudges once: a second stop takes the completion path", () => {
    expect(
      stopAction({ role: "feature_build", doc: doc({}, { nudgedFor: "launch-1" }), waiting: idle }),
    ).toBe("complete");
  });

  it("nudges again in a new launch", () => {
    expect(
      stopAction({ role: "feature_build", doc: doc({}, { nudgedFor: "launch-0" }), waiting: idle }),
    ).toBe("nudge");
  });

  it("does not nudge a launch that called finish", () => {
    expect(
      stopAction({
        role: "feature_build",
        doc: doc({}, { finishedFor: "launch-1" }),
        waiting: idle,
      }),
    ).toBe("complete");
  });

  it("waits while the node waits on the user or an ask", () => {
    expect(stopAction({ role: "feature_build", doc: doc(), waiting: true })).toBe("wait");
    expect(waitsOnSomeone({ needsYou: "ask_user", approvals: [], openAsk: null })).toBe(true);
    expect(waitsOnSomeone({ needsYou: null, approvals: [], openAsk: null })).toBe(false);
  });

  // Tree 841: the default Needs-you mode is `text`, where every final answer sets
  // `turn_finished`. That is a silent stop, not a question, so the node still gets its nudge.
  it("does not count a finished turn in text mode as waiting", () => {
    expect(waitsOnSomeone({ needsYou: "turn_finished", approvals: [], openAsk: null })).toBe(false);
  });

  it("leaves hand-made branches, heads and settled nodes to the completion path", () => {
    expect(
      stopAction({ role: "feature_build", doc: doc({ planId: undefined }), waiting: idle }),
    ).toBe("complete");
    expect(
      stopAction({
        role: "feature_build",
        doc: doc({ kind: "head", parentId: null }),
        waiting: idle,
      }),
    ).toBe("complete");
    expect(
      stopAction({ role: "feature_build", doc: doc({ lifecycle: "completed" }), waiting: idle }),
    ).toBe("complete");
  });

  // Tree-roles FR-P4: the nudge says "so your parent can decide"; only a HEAD-led tree's Build
  // node has a parent that judges it.
  it("does not nudge a Build node with no judging parent", () => {
    for (const role of ["plain_build", undefined] as const) {
      expect(stopAction({ role, doc: doc(), waiting: idle })).toBe("complete");
    }
  });
});
