import type { Context } from "@earendil-works/chord/context";
import type { DocumentReader } from "@earendil-works/pi-durable";
import type { AreaReview } from "@pi-canopy/shared/gate/gate";
import type { ForkGroup } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import type { ReopenChildHandler } from "../judge";
import {
  type AreaReviewDeps,
  type AreaReviewRequest,
  areaRequestText,
  areaReviewGate,
  parseAreaReply,
  type ReviewArea,
} from "./area-review";
import { serverRollUpText } from "./roll-up-writer";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "fork",
    title: "Node",
    rootId: "1",
    parentId: "sub",
    forkGroupId: "g",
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

function group(branchIds: string[]): ForkGroup {
  return { id: "g", anchorEntryId: "e", branchIds, state: "settled", createdAt: 1 };
}

type Setup = {
  readonly children: Record<string, ThreadDoc>;
  readonly sub?: Partial<ThreadDoc>;
  readonly reviewer?: ReviewArea | undefined;
  readonly judge?: ReopenChildHandler;
};

/** A fake area: sub-head `sub` with `children`, recording reviews, judge calls and records. */
function area(setup: Setup) {
  const rows: Record<string, ThreadDoc> = {
    sub: doc({ mode: "discuss", title: "Area", brief: "Build the area", ...setup.sub }),
    ...setup.children,
  };
  const requests: AreaReviewRequest[] = [];
  const judged: Parameters<ReopenChildHandler>[0][] = [];
  const records: AreaReview[] = [];
  const deps: AreaReviewDeps = {
    view: {
      thread: (id) => (rows[id] === undefined ? undefined : { doc: rows[id] }),
      forkGroups: (id) => (id === "sub" ? [group(Object.keys(setup.children))] : []),
      status: () => ({ kind: "idle" }),
      runtime: () => ({ turnStartedBy: null }),
    },
    read: { snapshot: async () => undefined } as unknown as DocumentReader,
    context: {} as Context,
    noteText: async (row) => `note of ${row.title}`,
    reviewer:
      "reviewer" in setup
        ? setup.reviewer === undefined
          ? undefined
          : async (request) => {
              requests.push(request);
              return setup.reviewer!(request);
            }
        : undefined,
    judge: async (input) => {
      judged.push(input);
      return setup.judge === undefined
        ? { ok: true, stopped: null, title: rows[input.childId]?.title ?? "" }
        : setup.judge(input);
    },
    api: {} as AreaReviewDeps["api"],
    record: async (review) => {
      records.push(review);
      rows.sub = { ...rows.sub!, areaReview: review };
    },
    run: async () => ({ kind: "ok", stdout: "diff --git a/x.ts b/x.ts\n+x\n" }),
    now: () => 5,
  };
  return { deps, requests, judged, records };
}

const two = {
  a: doc({ title: "A", noteId: "n1", build: { branch: "b", worktree: "/w", startSha: "s" } }),
  b: doc({ title: "B", noteId: "n2", build: { branch: "b", worktree: "/w", startSha: "s" } }),
};

describe("parseAreaReply (K8b)", () => {
  it("reads approve and reopen, and refuses a node out of range", () => {
    expect(parseAreaReply('ok {"verdict":"approve"}', 2)).toEqual({ verdict: "approve" });
    const reopen =
      '{"verdict":"reopen","reopen":[{"child":2,"tag":"acceptance","feedback":"Names differ."}]}';
    expect(parseAreaReply(reopen, 2)).toEqual({
      verdict: "reopen",
      reopen: [{ child: 2, tag: "acceptance", feedback: "Names differ." }],
    });
    expect(() => parseAreaReply(reopen, 1)).toThrow("no node 2");
    expect(() => parseAreaReply('{"verdict":"reopen","reopen":[]}', 2)).toThrow("review reply:");
  });

  it("the request lists the brief, each note, and Build diffs only", () => {
    const text = areaRequestText({
      threadId: "sub",
      title: "Area",
      brief: "Build it",
      children: [
        { id: "a", title: "A", build: true, note: "did A", diff: "+a" },
        { id: "d", title: "D", build: false, note: "chose D", diff: "" },
      ],
    });
    expect(text).toContain("## Brief\nBuild it");
    expect(text).toContain("## Node 1: A (Build)");
    expect(text).toContain("### Diff\n+a");
    expect(text).toContain("## Node 2: D (Discuss)\n\n### Note\nchose D");
    expect(text.match(/### Diff/g)).toHaveLength(1);
  });
});

describe("areaReviewGate (K8b)", () => {
  it("one Build child and no review flag: no review", async () => {
    const t = area({ children: { a: two.a }, reviewer: async () => ({ verdict: "approve" }) });
    expect(await areaReviewGate(t.deps, "sub")).toEqual({ kind: "proceed", review: undefined });
    expect(t.requests).toHaveLength(0);
  });

  it("two Build children: one review, recorded, and not repeated for the same notes", async () => {
    const t = area({ children: two, reviewer: async () => ({ verdict: "approve" }) });
    const first = await areaReviewGate(t.deps, "sub");
    expect(first).toMatchObject({ kind: "proceed", review: { verdict: "approve" } });
    expect(t.requests[0]?.children.map((child) => child.note)).toEqual(["note of A", "note of B"]);
    expect(t.requests[0]?.children[0]?.diff).toContain("+x");
    expect(t.records).toEqual([
      { signature: "a:n1,b:n2", verdict: "approve", feedback: "", at: 5 },
    ]);

    await areaReviewGate(t.deps, "sub");
    expect(t.requests).toHaveLength(1);
  });

  it("reopen: the judge reopens the named child and the roll-up waits until its note changes", async () => {
    const t = area({
      children: two,
      reviewer: async () => ({
        verdict: "reopen",
        reopen: [{ child: 2, tag: "acceptance", feedback: "B ignores A's type." }],
      }),
    });
    expect(await areaReviewGate(t.deps, "sub")).toEqual({ kind: "wait" });
    expect(t.judged).toMatchObject([
      { threadId: "sub", childId: "b", tag: "acceptance", feedback: "B ignores A's type." },
    ]);
    expect(t.judged[0]?.callId).toMatch(/^area:[0-9a-f]{12}:0$/);
    expect(t.records[0]).toMatchObject({ verdict: "reopen", feedback: "B: B ignores A's type." });

    // Same notes (say the judge stopped the node for you): still waits, no second call.
    expect(await areaReviewGate(t.deps, "sub")).toEqual({ kind: "wait" });
    expect(t.requests).toHaveLength(1);
  });

  it("a review that throws, or names nothing the judge accepts, lets the roll-up go ahead", async () => {
    const thrown = area({
      children: two,
      reviewer: async () => {
        throw new Error("model down");
      },
    });
    expect(await areaReviewGate(thrown.deps, "sub")).toMatchObject({
      kind: "proceed",
      review: { verdict: "error", feedback: "model down" },
    });

    const refused = area({
      children: two,
      reviewer: async () => ({
        verdict: "reopen",
        reopen: [{ child: 1, tag: "scope", feedback: "x" }],
      }),
      judge: async () => ({ ok: false, message: "not Done" }),
    });
    const gate = await areaReviewGate(refused.deps, "sub");
    expect(gate).toMatchObject({ kind: "proceed", review: { verdict: "error" } });
    expect(gate.kind === "proceed" && gate.review?.feedback).toContain("A: not Done");
  });

  it("no reviewer configured: the roll-up goes ahead unrecorded", async () => {
    const t = area({ children: two, reviewer: undefined });
    expect(await areaReviewGate(t.deps, "sub")).toEqual({ kind: "proceed", review: undefined });
    expect(t.records).toHaveLength(0);
  });

  it("the roll-up text says what the review did", () => {
    const base = { title: "Area", children: [] };
    const review = { signature: "s", feedback: "model down", at: 1 };
    expect(serverRollUpText({ ...base, review: { ...review, verdict: "approve" } })).toContain(
      "An area reviewer checked that the pieces fit and approved them.",
    );
    expect(serverRollUpText({ ...base, review: { ...review, verdict: "error" } })).toContain(
      "The area review did not run (model down).",
    );
  });
});
