import type { GateRecord } from "@pi-canopy/shared/gate/gate";
import type { Note } from "@pi-canopy/shared/journal/journal";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { needsParent } from "./needs-parent";
import { treeFacts } from "../tree-done";
import { headWake } from "./head-wake";
import { firstSentence, serverRollUpText } from "./roll-up-writer";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "fork",
    title: "Node",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "completed",
    archived: false,
    dependsOn: [],
    summary: "done",
    dropReason: null,
    createdAt: 1,
    ...overrides,
  };
}

const pass: GateRecord = {
  result: "pass",
  requestId: "r",
  failures: 0,
  toParent: false,
  failed: [],
  filesOutsideOwns: [],
  manual: 0,
  at: 1,
};

describe("needsParent (K5)", () => {
  it("a passed gate needs nothing; everything unclear does", () => {
    expect(needsParent(doc({ gate: pass }))).toBe(false);
    expect(
      needsParent(doc({ gate: { ...pass, result: "fail", failures: 3, toParent: true } })),
    ).toBe(true);
    expect(needsParent(doc({ gate: { ...pass, result: "env", toParent: true } }))).toBe(true);
    expect(needsParent(doc({ gate: { ...pass, manual: 1 } }))).toBe(true);
    // K8: approved manual bars need no parent; an errored review still does.
    const review = { feedback: "", needsYou: [] };
    expect(
      needsParent(doc({ gate: { ...pass, manual: 1, review: { ...review, verdict: "approve" } } })),
    ).toBe(false);
    expect(
      needsParent(doc({ gate: { ...pass, manual: 1, review: { ...review, verdict: "error" } } })),
    ).toBe(true);
    expect(needsParent(doc())).toBe(true);
  });

  it("dropped and rolled-up children need nothing", () => {
    expect(needsParent(doc({ lifecycle: "dropped" }))).toBe(false);
    expect(needsParent(doc({ mode: "discuss", rolledUp: "agent" }))).toBe(false);
    expect(needsParent(doc({ mode: "discuss", rolledUp: "server" }))).toBe(false);
  });
});

describe("serverRollUpText (K6)", () => {
  const note: Note = {
    summary: "Added the parser. It handles quotes too.",
    filesChanged: ["a.ts", "b.ts"],
    filesOutsideOwns: ["shared/x.ts"],
    contracts: [],
    decisions: [{ decision: "Use zod", reason: "already a dependency" }],
    gaps: ["No fuzz tests"],
    verify: "pnpm test",
  };

  it("writes one line per child with its decisions and gaps", () => {
    const text = serverRollUpText({
      title: "Parser area",
      children: [
        { title: "Parser", outcome: "done", note, summary: null, dropReason: null },
        {
          title: "Docs",
          outcome: "done",
          note: undefined,
          summary: "Wrote docs.\nMore.",
          dropReason: null,
        },
        {
          title: "Old",
          outcome: "dropped",
          note: undefined,
          summary: null,
          dropReason: "not needed",
        },
      ],
    });
    expect(text).toMatchInlineSnapshot(`
      "Parser area: 2 of 3 nodes done, every code gate passed. Written by the server from the nodes' notes.

      - Parser: Added the parser. 2 files changed.
        - Decision: Use zod (already a dependency)
        - Gap: No fuzz tests
        - Changed outside its paths: shared/x.ts
      - Docs: Wrote docs.
      - Old: dropped (not needed)."
    `);
  });

  it("does not claim gates passed when every child was dropped", () => {
    const text = serverRollUpText({
      title: "Sub",
      children: [
        { title: "A", outcome: "dropped", note: undefined, summary: null, dropReason: "x" },
        { title: "B", outcome: "dropped", note: undefined, summary: null, dropReason: "y" },
      ],
    });
    expect(text.split("\n")[0]).toBe(
      "Sub: all 2 nodes dropped, nothing landed. Written by the server from the nodes' notes.",
    );
  });

  it("firstSentence stops at the first sentence end and caps length", () => {
    expect(firstSentence("Version 1.2 shipped. Then more.")).toBe("Version 1.2 shipped.");
    expect(firstSentence("x".repeat(300))).toHaveLength(240);
  });
});

describe("headWake (K7)", () => {
  it("wakes the HEAD for questions, unresolved nodes, edits, you and tree done; queues the rest", () => {
    expect(headWake("question")).toBe("now");
    expect(headWake("unresolved_node")).toBe("now");
    expect(headWake("tree_edit")).toBe("now");
    expect(headWake("user_message")).toBe("now");
    expect(headWake("tree_done")).toBe("now");
    expect(headWake("roll_up")).toBe("queue");
    expect(headWake("passed_settle")).toBe("queue");
  });
});

describe("treeFacts (K7)", () => {
  it("lists each node's gate, the open gaps, and the roll-ups an area lead wrote", () => {
    const text = treeFacts([
      {
        id: "2",
        row: doc({
          title: "Parser",
          gate: { ...pass, filesOutsideOwns: ["README.md"] },
          summary: "Added the parser. More.\n\nGaps:\n- No e2e test\n\nVerify: pnpm test",
        }),
      },
      {
        id: "3",
        row: doc({ title: "Area", mode: "discuss", rolledUp: "agent", summary: "Area ok." }),
      },
      { id: "4", row: doc({ title: "Old", lifecycle: "dropped", dropReason: "not needed" }) },
    ]);
    expect(text).toContain(
      "- Parser (id 2): done, gate passed, 1 changed outside its paths. Added the parser.",
    );
    expect(text).toContain("- Area (id 3): done, no code gate, rolled up. Area ok.");
    expect(text).toContain("- Old (id 4): dropped (not needed)");
    expect(text).toContain("Open gaps from the nodes' notes:\n- Parser: No e2e test");
    expect(text).toContain("### Roll-up: Area\n\nArea ok.");
  });
});
