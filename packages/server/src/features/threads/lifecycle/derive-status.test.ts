import type { ThreadDoc, Verdict } from "@pi-canopy/shared/threads/thread-doc";
import {
  THREAD_STATUS_PRECEDENCE,
  ThreadStatusSchema,
  type ThreadStatus,
} from "@pi-canopy/shared/threads/thread-status";
import { describe, expect, it } from "vitest";
import {
  deriveStatus,
  type ForkGroupProgress,
  IDLE_RUNTIME,
  isBlockingDependency,
  type ThreadGraph,
  type ThreadRuntime,
} from "./derive-status";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "fork",
    title: "Branch",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 1,
    ...overrides,
  };
}

function graph({
  threads = {},
  openGroup = null,
  descendants = { settled: 0, total: 0 },
}: {
  threads?: Record<string, ThreadDoc>;
  openGroup?: ForkGroupProgress | null;
  descendants?: { settled: number; total: number };
} = {}): ThreadGraph {
  return {
    thread: (id) => threads[id],
    openForkGroup: () => openGroup,
    descendantProgress: () => descendants,
  };
}

function status(
  thread: Partial<ThreadDoc>,
  runtime: Partial<ThreadRuntime> = {},
  g: ThreadGraph = graph(),
): ThreadStatus {
  return deriveStatus({ id: "t", doc: doc(thread) }, g, { ...IDLE_RUNTIME, ...runtime });
}

const doneDep = doc({ lifecycle: "completed" });
const openDep = doc({ lifecycle: "active" });

describe("deriveStatus precedence source", () => {
  it("THREAD_STATUS_PRECEDENCE lists every status kind exactly once", () => {
    const kinds = ThreadStatusSchema.options.map((option) => option.shape.kind.value);
    expect([...THREAD_STATUS_PRECEDENCE].toSorted()).toEqual(kinds.toSorted());
    expect(new Set(THREAD_STATUS_PRECEDENCE).size).toBe(THREAD_STATUS_PRECEDENCE.length);
  });
});

describe("deriveStatus: tree workflow U1", () => {
  const liveBelow = graph({ descendants: { settled: 1, total: 3 } });

  it("a Done discuss sub-head with a live descendant waits, counting every descendant", () => {
    expect(status({ lifecycle: "completed" }, {}, liveBelow)).toEqual({
      kind: "waiting",
      settled: 1,
      total: 3,
    });
  });
  it("a Done discuss sub-head whose descendants all settled is Done", () => {
    const settled = graph({ descendants: { settled: 3, total: 3 } });
    expect(status({ lifecycle: "completed" }, {}, settled)).toEqual({ kind: "done" });
  });
  it("a Done Build node stays Done whatever runs below it", () => {
    expect(status({ lifecycle: "completed", mode: "build" }, {}, liveBelow)).toEqual({
      kind: "done",
    });
  });
  it("a Done HEAD is not a sub-head and stays Done", () => {
    expect(status({ lifecycle: "completed", kind: "head", parentId: null }, {}, liveBelow)).toEqual(
      { kind: "done" },
    );
  });
  it("Checking: the gate runs, above Building", () => {
    expect(status({ mode: "build" }, { run: "active", gate: { state: "checking" } })).toEqual({
      kind: "checking",
    });
  });
  it("Checks queued: the gate waits, carrying when it queued", () => {
    expect(status({ mode: "build" }, { gate: { state: "queued", since: 42 } })).toEqual({
      kind: "checks_queued",
      since: 42,
    });
  });
  const askView = {
    askId: "n1:a",
    question: "Which names?",
    kind: "code",
    toId: "n2",
    toTitle: "Auth API",
  } as const;
  it("Waiting on node: a parked ask to another node names it, above Building", () => {
    const openAsk = { to: "node", nodeId: "n2", title: "Auth API", view: askView } as const;
    expect(status({ mode: "build" }, { run: "active", openAsk })).toEqual({
      kind: "waiting_on_node",
      nodeId: "n2",
      title: "Auth API",
    });
  });
  it("Waiting on parent: a parked ask to the parent", () => {
    const openAsk = { to: "parent", handedOverFrom: null, view: askView } as const;
    expect(status({}, { run: "active", openAsk })).toEqual({ kind: "waiting_on_parent" });
  });
  it("Waiting on parent: names the node a timed-out ask was handed over from", () => {
    const openAsk = { to: "parent", handedOverFrom: "Auth API", view: askView } as const;
    expect(status({}, { openAsk })).toEqual({
      kind: "waiting_on_parent",
      handedOverFrom: "Auth API",
    });
  });
  it("Done wins over a stale gate or ask", () => {
    expect(
      status({ lifecycle: "completed" }, { gate: { state: "checking" }, openAsk: null }),
    ).toEqual({ kind: "done" });
  });
});

describe("deriveStatus: one case per FR-12 row (plus §12.3/§12.4 additions)", () => {
  it("Archived: archived flag set", () => {
    expect(status({ archived: true })).toEqual({ kind: "archived" });
  });
  it("Dropped: lifecycle dropped", () => {
    expect(status({ lifecycle: "dropped" })).toEqual({ kind: "dropped" });
  });
  it("Done: lifecycle completed", () => {
    expect(status({ lifecycle: "completed" })).toEqual({ kind: "done" });
  });
  it("Needs you: a Done feature node whose integration conflicts (FR-M2)", () => {
    expect(status({ lifecycle: "completed" }, { needsYou: "merge_conflict" })).toEqual({
      kind: "needs_you",
      cause: "merge_conflict",
    });
  });
  it("Archived still wins over an integration conflict", () => {
    expect(
      status({ lifecycle: "completed", archived: true }, { needsYou: "merge_conflict" }),
    ).toEqual({ kind: "archived" });
  });
  it("Completing: the completion summary runs (§12.3)", () => {
    expect(status({}, { completing: true })).toEqual({ kind: "completing" });
  });
  it("Building: build mode and a run is active", () => {
    expect(status({ mode: "build" }, { run: "active" })).toEqual({ kind: "building" });
  });
  it("Discussing: discuss mode and a run is active", () => {
    expect(status({ mode: "discuss" }, { run: "active" })).toEqual({ kind: "discussing" });
  });
  it("Queued #n: in the build queue at position n", () => {
    expect(status({}, { queuePosition: 3 })).toEqual({ kind: "queued", position: 3 });
  });
  it("Failed: the last run ended with runFailure, with its reason", () => {
    expect(status({}, { lastRunFailure: "rate limited" })).toEqual({
      kind: "failed",
      reason: "rate limited",
    });
  });
  it("Waiting n/m: has an open fork group", () => {
    expect(
      status({}, {}, graph({ openGroup: { settled: 1, total: 3, splitting: false } })),
    ).toEqual({
      kind: "waiting",
      settled: 1,
      total: 3,
    });
  });
  it("Needs you beats Waiting n/m when you must act: a HEAD asked you while its node waits on it", () => {
    const open = graph({ openGroup: { settled: 0, total: 1, splitting: false } });
    const head = { kind: "head", mode: "discuss" } as const;
    expect(status(head, { needsYou: "ask_user" }, open)).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
    const approval = { taskId: 9, callId: "c", tool: "bash", reason: "r", detail: "git push" };
    expect(status(head, { approvals: [approval] }, open)).toEqual({
      kind: "needs_you",
      cause: "approval",
    });
    // A finished turn is not your move while the nodes work: the HEAD still waits on them.
    expect(status(head, { needsYou: "turn_finished" }, open)).toEqual({
      kind: "waiting",
      settled: 0,
      total: 1,
    });
  });
  it("a build thread is never waiting n/m: its children wait on it (thread-structure FR-P1, FR-R5)", () => {
    const open = graph({ openGroup: { settled: 0, total: 2, splitting: false } });
    expect(status({ mode: "build", lifecycle: "draft" }, {}, open)).toEqual({ kind: "ready" });
    expect(status({ mode: "build" }, {}, open)).toEqual({ kind: "idle" });
  });
  it("the Improve root's HEAD is never waiting, even with an open legacy group", () => {
    const open = graph({ openGroup: { settled: 0, total: 2, splitting: false } });
    expect(status({ kind: "head", system: "improve" }, {}, open)).toEqual({ kind: "idle" });
  });
  it("Waiting on sibling: a dependency is not Done", () => {
    const g = graph({ threads: { a: doneDep, b: openDep } });
    expect(status({ dependsOn: ["a", "b"] }, {}, g)).toEqual({ kind: "waiting_on_sibling" });
  });
  it("Waiting on sibling: a non-sibling dependency (another parent, FR-11) blocks the same way", () => {
    const cousin = doc({ parentId: "9", lifecycle: "active" });
    const g = graph({ threads: { c: cousin } });
    expect(status({ lifecycle: "draft", dependsOn: ["c"] }, {}, g)).toEqual({
      kind: "waiting_on_sibling",
    });
    const done = graph({ threads: { c: { ...cousin, lifecycle: "completed" } } });
    expect(status({ lifecycle: "draft", dependsOn: ["c"] }, {}, done)).toEqual({ kind: "ready" });
  });
  it("a draft that answered an ask before it started still waits on its dependency, then is Ready", () => {
    // Tree 4428: an ask ran one turn in draft Phase 3 while Phase 2 built. Its finished turn is
    // not the user's move, so it must not hide the wait or keep auto-start from firing.
    const answered = { needsYou: "turn_finished" as const };
    const building = graph({ threads: { p2: openDep } });
    expect(status({ lifecycle: "draft", dependsOn: ["p2"] }, answered, building)).toEqual({
      kind: "waiting_on_sibling",
    });
    const done = graph({ threads: { p2: doneDep } });
    expect(status({ lifecycle: "draft", dependsOn: ["p2"] }, answered, done)).toEqual({
      kind: "ready",
    });
  });
  it("a draft still needs you when it asked you something", () => {
    const g = graph({ threads: { p2: openDep } });
    const draft = { lifecycle: "draft" as const, dependsOn: ["p2"] };
    expect(status(draft, { needsYou: "ask_user" }, g)).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
  });
  it("an active thread's finished turn still needs you", () => {
    expect(status({ lifecycle: "active" }, { needsYou: "turn_finished" })).toEqual({
      kind: "needs_you",
      cause: "turn_finished",
    });
  });
  it("Ready: a dropped dependency no longer blocks (FR-12 note)", () => {
    const g = graph({ threads: { a: doc({ lifecycle: "dropped" }) } });
    expect(status({ lifecycle: "draft", dependsOn: ["a"] }, {}, g)).toEqual({ kind: "ready" });
  });
  it("Ready: a deleted (tombstoned) dependency no longer blocks", () => {
    const g = graph({ threads: { a: doc({ lifecycle: "active", deletedAt: 5 }) } });
    expect(status({ lifecycle: "draft", dependsOn: ["a"] }, {}, g)).toEqual({ kind: "ready" });
  });
  it("Ready: a dependency missing from the graph no longer blocks", () => {
    expect(status({ lifecycle: "draft", dependsOn: ["gone"] })).toEqual({ kind: "ready" });
  });
  it("Waiting on sibling: one blocking dependency among ignored ones still blocks", () => {
    const g = graph({ threads: { a: doc({ lifecycle: "dropped" }), b: openDep } });
    expect(status({ lifecycle: "draft", dependsOn: ["a", "gone", "b"] }, {}, g)).toEqual({
      kind: "waiting_on_sibling",
    });
  });
  it("chain A→B→C with B dropped: C no longer waits on B", () => {
    // C depends on B, B depends on A; A is still open.
    const threads = {
      a: doc({ lifecycle: "active" }),
      b: doc({ lifecycle: "dropped", dependsOn: ["a"] }),
    };
    const g = graph({ threads });
    expect(status({ lifecycle: "draft", dependsOn: ["b"] }, {}, g)).toEqual({ kind: "ready" });
  });
  it("isBlockingDependency: only a present, live, not-Done dependency blocks", () => {
    expect(isBlockingDependency(openDep)).toBe(true);
    expect(isBlockingDependency(doc({ lifecycle: "draft" }))).toBe(true);
    expect(isBlockingDependency(doneDep)).toBe(false);
    expect(isBlockingDependency(doc({ lifecycle: "dropped" }))).toBe(false);
    expect(isBlockingDependency(doc({ deletedAt: 1 }))).toBe(false);
    expect(isBlockingDependency(undefined)).toBe(false);
  });
  it("Behind dep: a dependency got new commits (§12.4)", () => {
    expect(status({}, { behindDep: true })).toEqual({ kind: "behind_dep" });
  });
  it("Ready: draft with all dependencies Done", () => {
    const g = graph({ threads: { a: doneDep } });
    expect(status({ lifecycle: "draft", dependsOn: ["a"] }, {}, g)).toEqual({ kind: "ready" });
  });
  it("Needs you: carries its cause (§12.3)", () => {
    expect(status({}, { needsYou: "ask_user" })).toEqual({ kind: "needs_you", cause: "ask_user" });
    expect(status({}, { needsYou: "merge_conflict" })).toEqual({
      kind: "needs_you",
      cause: "merge_conflict",
    });
  });
  it("Needs you: a run parked on an approval is not Building or Discussing", () => {
    const parked = {
      run: "active" as const,
      approvals: [{ taskId: 9, callId: "c", tool: "bash", reason: "r", detail: "git remote add" }],
    };
    for (const mode of ["build", "discuss"] as const) {
      expect(status({ mode }, parked)).toEqual({ kind: "needs_you", cause: "approval" });
    }
    expect(status({ mode: "build" }, { ...parked, needsYou: "ask_user" })).toEqual({
      kind: "needs_you",
      cause: "approval",
    });
  });
  it("Idle: active, idle, and not needs you (§12.3)", () => {
    expect(status({})).toEqual({ kind: "idle" });
  });
  it("Merged: a feature root's HEAD whose feature branch is merged into base (FR-M3)", () => {
    const head = { kind: "head", featureBranch: "canopy/feat-x", featureOf: "9" } as const;
    expect(status({ ...head, mergeState: "merged" })).toEqual({ kind: "merged" });
    expect(status({ ...head, mergeState: "none" })).toEqual({ kind: "idle" });
    expect(status({ ...head, mergeState: "conflict" })).toEqual({ kind: "idle" });
  });
});

describe("deriveStatus: precedence conflicts, first match wins", () => {
  it("archived beats building", () => {
    expect(status({ archived: true, mode: "build" }, { run: "active" })).toEqual({
      kind: "archived",
    });
  });
  it("archived beats dropped and done", () => {
    expect(status({ archived: true, lifecycle: "dropped" })).toEqual({ kind: "archived" });
    expect(status({ archived: true, lifecycle: "completed" })).toEqual({ kind: "archived" });
  });
  describe("a Done node its parent stopped reopening (thread-structure FR-R1, FR-R2)", () => {
    const verdict = (tag: Verdict["tag"], n: number): Verdict => ({
      tag,
      feedback: `fix ${n}`,
      at: n,
      requestId: `v${n}`,
    });
    it("stays Done while reopens remain", () => {
      const verdicts = [verdict("tests", 1), verdict("scope", 2)];
      expect(status({ lifecycle: "completed", verdicts })).toEqual({ kind: "done" });
    });
    it("goes Needs-you on the third failed judgment (AC-B5)", () => {
      const verdicts = [verdict("tests", 1), verdict("scope", 2), verdict("build", 3)];
      expect(status({ lifecycle: "completed", verdicts })).toEqual({
        kind: "needs_you",
        cause: "reopen_cap",
      });
    });
    it("goes Needs-you Looping on the second equal tag, before the cap (AC-B5)", () => {
      const verdicts = [verdict("tests", 1), verdict("tests", 2)];
      expect(status({ lifecycle: "completed", verdicts })).toEqual({
        kind: "needs_you",
        cause: "looping",
      });
    });
  });
  it("a Discuss node whose edits stopped landing needs you (tree-roles FR-DE6)", () => {
    const discussEdit = {
      worktree: "/w",
      branch: "edit",
      target: "feature",
      forkSha: "abc",
      retried: true,
      blocked: "`npm run typecheck` exited with 1",
    };
    expect(status({ lifecycle: "active", discussEdit })).toEqual({
      kind: "needs_you",
      cause: "edit_blocked",
    });
    const { blocked: _cleared, ...landed } = discussEdit;
    expect(status({ lifecycle: "active", discussEdit: landed })).not.toEqual({
      kind: "needs_you",
      cause: "edit_blocked",
    });
  });
  it("merged beats a finished turn's Needs you and a failed run", () => {
    const merged = { kind: "head", featureBranch: "canopy/feat-x", mergeState: "merged" } as const;
    expect(status(merged, { needsYou: "turn_finished" })).toEqual({ kind: "merged" });
    expect(status(merged, { lastRunFailure: "boom" })).toEqual({ kind: "merged" });
  });
  it("discussing beats merged: chatting with a merged HEAD shows its run", () => {
    const merged = { kind: "head", featureBranch: "canopy/feat-x", mergeState: "merged" } as const;
    expect(status(merged, { run: "active" })).toEqual({ kind: "discussing" });
  });
  it("done beats completing (a stale completing flag after Done)", () => {
    expect(status({ lifecycle: "completed" }, { completing: true })).toEqual({ kind: "done" });
  });
  it("completing beats discussing", () => {
    expect(status({}, { completing: true, run: "active" })).toEqual({ kind: "completing" });
  });
  it("building beats queued and failed", () => {
    expect(
      status({ mode: "build" }, { run: "active", queuePosition: 1, lastRunFailure: "x" }),
    ).toEqual({ kind: "building" });
  });
  it("queued beats failed", () => {
    expect(status({}, { queuePosition: 2, lastRunFailure: "boom" })).toEqual({
      kind: "queued",
      position: 2,
    });
  });
  it("Splitting: a split runs on the open group, even before it has branches (W10.4)", () => {
    const g = graph({ openGroup: { settled: 0, total: 0, splitting: true } });
    expect(status({}, {}, g)).toEqual({ kind: "splitting" });
  });
  it("an empty open group is not waiting 0/0 (a failed split leaves one)", () => {
    const g = graph({ openGroup: { settled: 0, total: 0, splitting: false } });
    expect(status({}, {}, g)).toEqual({ kind: "idle" });
  });
  it("discussing beats splitting; splitting beats queued and waiting n/m", () => {
    const g = graph({ openGroup: { settled: 0, total: 2, splitting: true } });
    expect(status({}, { run: "active" }, g)).toEqual({ kind: "discussing" });
    expect(status({}, { queuePosition: 1 }, g)).toEqual({ kind: "splitting" });
  });
  it("failed beats waiting n/m", () => {
    const g = graph({ openGroup: { settled: 0, total: 2, splitting: false } });
    expect(status({}, { lastRunFailure: "boom" }, g)).toEqual({ kind: "failed", reason: "boom" });
  });
  it("waiting n/m beats waiting on sibling", () => {
    const g = graph({
      threads: { b: openDep },
      openGroup: { settled: 0, total: 2, splitting: false },
    });
    expect(status({ dependsOn: ["b"] }, {}, g)).toEqual({ kind: "waiting", settled: 0, total: 2 });
  });
  it("needs you beats waiting on sibling: a merge conflict while a dependency is still open", () => {
    const g = graph({ threads: { b: openDep } });
    expect(
      status(
        { mode: "build", dependsOn: ["b"] },
        { needsYou: "merge_conflict", behindDep: true },
        g,
      ),
    ).toEqual({ kind: "needs_you", cause: "merge_conflict" });
  });
  it("needs you beats behind dep and ready", () => {
    expect(status({}, { behindDep: true, needsYou: "ask_user" })).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
    expect(status({ lifecycle: "draft" }, { needsYou: "ask_user" })).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
    // A draft's finished side turn (an ask answered before it started) is not a Needs-you cause.
    expect(status({ lifecycle: "draft" }, { needsYou: "turn_finished" })).toEqual({
      kind: "ready",
    });
  });
  it("behind dep beats waiting on sibling", () => {
    const g = graph({ threads: { b: openDep } });
    expect(status({ lifecycle: "draft", dependsOn: ["b"] }, { behindDep: true }, g)).toEqual({
      kind: "behind_dep",
    });
  });
  it("waiting on sibling beats ready", () => {
    const g = graph({ threads: { b: openDep } });
    expect(status({ lifecycle: "draft", dependsOn: ["b"] }, {}, g)).toEqual({
      kind: "waiting_on_sibling",
    });
  });
  it("behind dep beats ready", () => {
    expect(status({ lifecycle: "draft" }, { behindDep: true })).toEqual({ kind: "behind_dep" });
  });
  it("needs you beats idle", () => {
    expect(status({}, { needsYou: "turn_finished" })).toEqual({
      kind: "needs_you",
      cause: "turn_finished",
    });
  });
  it("every result parses as a ThreadStatus", () => {
    const results = [
      status({}, { queuePosition: 1 }),
      status({}, {}, graph({ openGroup: { settled: 2, total: 2, splitting: false } })),
      status({}, { lastRunFailure: "" }),
    ];
    for (const result of results) expect(ThreadStatusSchema.parse(result)).toEqual(result);
  });
});

describe("deriveStatus: a driver that handed its feature to a HEAD (thread-structure B1)", () => {
  const root = (overrides: Partial<ThreadDoc> = {}) =>
    doc({ kind: "head", featureOf: "t", lead: "head", rootId: "r", parentId: null, ...overrides });
  const driver = { kind: "side_quest", featureRootId: "r" } as const;
  const launched = graph({ threads: { r: root() } });

  it("is Done once its last turn finished", () => {
    expect(status(driver, { needsYou: "turn_finished" }, launched)).toEqual({ kind: "done" });
    expect(status(driver, {}, launched)).toEqual({ kind: "done" });
  });

  it("is Done after the feature merges", () => {
    const merged = graph({ threads: { r: root({ mergeState: "merged" }) } });
    expect(status(driver, { needsYou: "turn_finished" }, merged)).toEqual({ kind: "done" });
  });

  it("still shows a run, a failure, an approval and a question", () => {
    expect(status(driver, { run: "active" }, launched)).toEqual({ kind: "discussing" });
    expect(status(driver, { lastRunFailure: "boom" }, launched)).toEqual({
      kind: "failed",
      reason: "boom",
    });
    expect(status(driver, { needsYou: "ask_user" }, launched)).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
    const approval = { needsYou: "approval", approvals: [{}] } as unknown as ThreadRuntime;
    expect(status(driver, approval, launched)).toMatchObject({ kind: "needs_you" });
  });

  it("still needs you after a launch into a driver-led root, which reports back to it", () => {
    const driverLed = graph({ threads: { r: root({ lead: undefined }) } });
    expect(status(driver, { needsYou: "turn_finished" }, driverLed)).toEqual({
      kind: "needs_you",
      cause: "turn_finished",
    });
  });

  it("still needs you when the root is not its own feature", () => {
    const other = graph({ threads: { r: root({ featureOf: "someone-else" }) } });
    expect(status(driver, { needsYou: "turn_finished" }, other)).toEqual({
      kind: "needs_you",
      cause: "turn_finished",
    });
  });
});

describe("deriveStatus: a turn a node started in a HEAD-led tree", () => {
  const head = doc({ kind: "head", lead: "head", rootId: "1", parentId: null, featureOf: "d" });
  const tree = graph({ threads: { "1": head } });
  const subHead = { mode: "discuss", planId: "p" } as const;
  const finished = { needsYou: "turn_finished" } as const;

  it("a sub-head that answered a child's question is Idle, not Needs you", () => {
    expect(status(subHead, { ...finished, turnStartedBy: "node" }, tree)).toEqual({ kind: "idle" });
  });

  it("a HEAD that answered a sub-head is Idle, not Needs you", () => {
    const g = graph({ threads: { t: { ...head, rootId: "t" } } });
    const asHead = { kind: "head", lead: "head", rootId: "t", parentId: null } as const;
    expect(status(asHead, { ...finished, turnStartedBy: "node" }, g)).toEqual({ kind: "idle" });
  });

  it("a sub-head still needs you after a turn you started", () => {
    for (const turnStartedBy of ["you", null] as const) {
      expect(status(subHead, { ...finished, turnStartedBy }, tree)).toEqual({
        kind: "needs_you",
        cause: "turn_finished",
      });
    }
  });

  it("a sub-head's own ask_user still needs you after a node started the turn", () => {
    expect(status(subHead, { needsYou: "ask_user", turnStartedBy: "node" }, tree)).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
  });

  it("other roles keep turn_finished from a node-started turn", () => {
    const plainRoot = graph({
      threads: { "1": doc({ kind: "head", rootId: "1", parentId: null }) },
    });
    const cases: [Partial<ThreadDoc>, ThreadGraph][] = [
      [{ mode: "build", planId: "p" }, tree], // feature Build node
      [{ mode: "discuss" }, tree], // helper: no plan
      [subHead, plainRoot], // Discuss node under a plain root
    ];
    for (const [thread, g] of cases) {
      expect(status(thread, { ...finished, turnStartedBy: "node" }, g)).toEqual({
        kind: "needs_you",
        cause: "turn_finished",
      });
    }
  });
});
