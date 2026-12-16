import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { ProposedThread } from "@pi-canopy/shared/threads/agent-tools";
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer } from "@/app/testing";
import { createPlanService, type PlanService } from "@/features/plans/plan-service";
import { createProposePlan } from "@/features/threads/forks/propose-threads";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import type { BranchService } from "@/features/threads/forks/branches";
import { createRootService } from "@/features/threads/roots";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  appendUserMessage,
  conversationIdOf,
  createTestRepo,
  type TestRepo,
} from "@/features/threads/testing";
import { createFeatureLauncher, FEATURE_BRIEF_ENTRY, type PiRootLauncher } from "./feature-launch";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-feature-launch-")));
  repo = await createTestRepo(join(dir, "repo"));
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

type Setup = {
  server: CanopyServer;
  threads: ThreadsFeature;
  driverId: string;
  service: (branches?: Pick<BranchService, "addBranch">) => PlanService;
};

/** A server with an Improve root and one driver in it; `service` launches its plans. */
async function setup(piRoots?: () => PiRootLauncher): Promise<Setup> {
  const threads = createThreadsFeature();
  const server = await bootTestServer({ dir, features: [modelsFeature, threads] });
  open.push(server);
  const { harness } = server;
  const projection = threads.projection();
  await projection.ready();
  const roots = createRootService({ harness, projection, context: ctx });
  const improve = await roots.createRoot({
    requestId: RequestIdSchema.parse("improve"),
    title: "Improve",
    repoPath: repo.path,
    system: "improve",
  });
  if (improve.kind === "repo_invalid" || improve.kind === "task_refused") {
    throw new Error(improve.message);
  }
  // The project's Improve root (a project id makes FR-E8's enabled set apply).
  const improveThread = projection.thread(improve.rootId);
  if (improveThread === undefined) throw new Error("no improve root");
  await harness.commit(async (tx) => {
    const row = await tx.doc(ThreadDocs, improve.rootId, improveThread.doc);
    row.projectId = "proj";
  }, ctx);
  const improveConversation = await conversationIdOf(harness, improve.rootId);
  await appendUserMessage({
    harness,
    conversationId: improveConversation,
    text: "hi",
    timestamp: 1,
  });
  const driver = await threads.branches().sideQuest({
    parentId: improve.rootId,
    requestId: "driver",
    title: "Driver",
    brief: "Make search faster",
  });
  if (driver.kind !== "created") throw new Error(driver.kind);
  const features = createFeatureLauncher({
    harness,
    projection,
    enabledExtensions: async (projectId) => (projectId === "proj" ? ["global:enabled"] : []),
    piRoots,
    context: ctx,
  });
  return {
    server,
    threads,
    driverId: driver.threadId,
    service: (branches = threads.branches()) =>
      createPlanService({ plans: threads.plans(), projection, branches, features }),
  };
}

function node(key: string, extra: Partial<PlanBranch> = {}): PlanBranch {
  return {
    key,
    title: `Node ${key}`,
    brief: `Do ${key}`,
    mode: "build",
    dependsOn: [],
    tags: [],
    // A plan with no warnings launches without a confirmation (W12.6).
    owns: [`src/${key}`],
    accept: ["pnpm test"],
    ...extra,
  };
}

async function proposePlan(
  s: Setup,
  id: string,
  branches: PlanBranch[],
  after?: string[],
): Promise<Plan> {
  return s.threads.plans().create({
    id,
    threadId: s.driverId,
    ...(after === undefined ? {} : { after }),
    toolCallId: `call-${id}`,
    taskId: `task-${id}`,
    branches,
    state: "pending",
    createdAt: 1,
    updatedAt: 1,
  });
}

function doc(s: Setup, id: string) {
  const thread = s.threads.projection().thread(id);
  if (thread === undefined) throw new Error(`no thread ${id}`);
  return thread.doc;
}

function featureRoots(s: Setup) {
  return s.threads
    .projection()
    .threads()
    .filter((t) => t.doc.featureOf === s.driverId);
}

const BRIEF = { title: "Faster search", text: "# Faster search\n\nGoal: search under 100 ms." };

describe("feature launch (FR-I6, FR-I7)", () => {
  it("a project on the pi engine launches a pi tree with the brief and spawns no nodes", async () => {
    const launched: Parameters<PiRootLauncher["launch"]>[0][] = [];
    const piRoots: PiRootLauncher = {
      runsOnPi: (projectId) => projectId === "proj",
      isPiRoot: (rootId) => rootId === "pt_00000000-0000-0000-0000-000000000001",
      launch: (input) => {
        launched.push(input);
        return "pt_00000000-0000-0000-0000-000000000001";
      },
    };
    const s = await setup(() => piRoots);
    await proposePlan(s, "p1", [node("b1")]);
    const result = await s.service().launch({ planId: "p1", requestId: "r1", brief: BRIEF });
    if (result.kind !== "ok" || result.plan.state !== "launched") {
      throw new Error(`not launched: ${JSON.stringify(result)}`);
    }
    expect(launched).toEqual([
      {
        projectId: "proj",
        title: BRIEF.title,
        brief: BRIEF.text,
        cwd: repo.path,
        git: {
          repoPath: repo.path,
          branch: "canopy/feat-faster-search",
          mergeInto: "main",
          baseSha: expect.stringMatching(/^[0-9a-f]{7,40}$/),
        },
        featureOf: s.driverId,
      },
    ]);
    // The HEAD proposes the plan's nodes itself; Launch spawned none and no Durable root.
    expect(result.plan.launched).toMatchObject({
      threadIds: {},
      piRootId: "pt_00000000-0000-0000-0000-000000000001",
    });
    expect(featureRoots(s)).toHaveLength(0);
    expect(doc(s, s.driverId)).toMatchObject({
      featureRootId: "pt_00000000-0000-0000-0000-000000000001",
      waves: 1,
    });
    expect(repo.git("rev-parse", "canopy/feat-faster-search")).toBe(repo.git("rev-parse", "main"));

    // A retry finds the record and launches nothing new.
    await expect(
      createFeatureLauncher({
        harness: s.server.harness,
        projection: s.threads.projection(),
        piRoots: () => piRoots,
        context: ctx,
      }).ensureRoot({ driverId: s.driverId, plan: result.plan, brief: BRIEF }),
    ).resolves.toEqual({ kind: "ok", rootId: "pt_00000000-0000-0000-0000-000000000001", pi: true });
    expect(launched).toHaveLength(1);
  }, 30_000);

  it("first launch creates the feature root, branch and nodes under their parents (AC-I3)", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [
      node("b1", {
        skills: ["tdd", "design"],
        runFirst: ["tdd"],
        extensions: ["global:picked"],
        model: "large",
      }),
      node("b2", {
        parent: { kind: "branch", key: "b1" },
        dependsOn: [{ kind: "branch", key: "b1" }],
      }),
    ]);
    const result = await s.service().launch({ planId: "p1", requestId: "r1", brief: BRIEF });
    if (result.kind !== "ok" || result.plan.state !== "launched") {
      throw new Error(`not launched: ${JSON.stringify(result)}`);
    }

    const driver = doc(s, s.driverId);
    const rootId = driver.featureRootId;
    expect(rootId).toBeDefined();
    expect(driver.waves).toBe(1);
    const root = doc(s, rootId ?? "");
    expect(root).toMatchObject({
      kind: "head",
      title: "Faster search",
      featureOf: s.driverId,
      featureBranch: "canopy/feat-faster-search",
      // Merge into base targets this; repo.baseBranch is the feature branch nodes fork from.
      featureBase: "main",
      // Thread-structure FR-C1: a launch makes the HEAD lead.
      lead: "head",
      repo: { path: repo.path, baseBranch: "canopy/feat-faster-search" },
    });
    expect(featureRoots(s)).toHaveLength(1);

    // The branch exists and starts at the base branch.
    expect(repo.git("rev-parse", "canopy/feat-faster-search")).toBe(repo.git("rev-parse", "main"));

    // The HEAD's first entry is the brief.
    const { harness } = s.server;
    const conversationId = await conversationIdOf(harness, rootId ?? "");
    const conversation = await harness.conversation(conversationId, ctx);
    const page = await conversation?.entries({}, 1, undefined, ctx);
    const first = page?.items[0];
    expect(first?.kind).toBe(FEATURE_BRIEF_ENTRY);
    expect(first?.model?.[0]).toMatchObject({ role: "user", content: BRIEF.text });

    // Nodes under their parents, with picks stamped and autoStart set after the stamp.
    const { b1, b2 } = result.plan.launched.threadIds;
    const n1 = doc(s, b1 ?? "");
    const n2 = doc(s, b2 ?? "");
    expect(n1).toMatchObject({
      rootId,
      parentId: rootId,
      skills: { picked: ["tdd", "design"], runFirst: ["tdd"] },
      // A Build leaf gets only what its branch names, not the project's enabled extensions.
      extensions: ["global:picked"],
      // K9: the plan node's model size.
      modelTier: "large",
    });
    expect(n2.modelTier).toBeUndefined();
    // U6: b1 → b2 is a Build chain, so both carry their place in it.
    expect(n1.chain).toEqual({ firstId: b1, index: 0, length: 2 });
    expect(n2.chain).toEqual({ firstId: b1, index: 1, length: 2 });
    expect(n2).toMatchObject({
      rootId,
      parentId: b1,
      dependsOn: [b1],
      skills: { picked: [], runFirst: [] },
      extensions: [],
    });
  }, 30_000);

  it("stamps project-enabled extensions on a Discuss node, not a Build leaf (NC2)", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [
      node("lead", { mode: "discuss", owns: [], extensions: ["global:picked"] }),
      node("leaf", { extensions: ["global:picked"] }),
    ]);
    const result = await s.service().launch({
      planId: "p1",
      requestId: "r1",
      brief: BRIEF,
      confirmedWarnings: [
        'discuss node "Node lead" owns no paths; only build nodes change code',
        'discuss node "Node lead" has an acceptance bar; only build nodes are gated (use review)',
      ],
    });
    if (result.kind !== "ok" || result.plan.state !== "launched") {
      throw new Error(`not launched: ${JSON.stringify(result)}`);
    }
    const { lead, leaf } = result.plan.launched.threadIds;
    expect(doc(s, lead ?? "").extensions).toEqual(["global:enabled", "global:picked"]);
    expect(doc(s, leaf ?? "").extensions).toEqual(["global:picked"]);
  }, 30_000);

  it("a later plan launches its own tree and counts the wave (multi-tree Grow FR-T1, FR-I7)", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [node("b1")]);
    const first = await s.service().launch({ planId: "p1", requestId: "r1", brief: BRIEF });
    if (first.kind !== "ok" || first.plan.state !== "launched") throw new Error("not launched");
    const rootId = doc(s, s.driverId).featureRootId ?? "";
    const n1 = first.plan.launched.threadIds.b1 ?? "";

    // A driver plan's thread references cannot point into another tree.
    await proposePlan(s, "p2", [node("b1", { parent: { kind: "thread", threadId: n1 } })]);
    const refused = await s.service().launch({ planId: "p2", requestId: "r2" });
    expect(refused).toMatchObject({ kind: "conflict" });
    expect(featureRoots(s)).toHaveLength(1);

    await proposePlan(s, "p3", [node("b1"), node("b2")]);
    const brief = { title: "Search UI", text: "# Search UI" };
    const second = await s.service().launch({ planId: "p3", requestId: "r3", brief });
    if (second.kind !== "ok" || second.plan.state !== "launched") throw new Error("not launched");
    const roots = featureRoots(s);
    expect(roots.map((t) => t.doc.title).sort()).toEqual(["Faster search", "Search UI"]);
    const secondRoot = roots.find((t) => t.id !== rootId)!;
    expect(secondRoot.doc.featureBranch).not.toBe(doc(s, rootId).featureBranch);
    expect(doc(s, s.driverId)).toMatchObject({ featureRootId: rootId, waves: 2 });
    for (const key of ["b1", "b2"]) {
      expect(doc(s, second.plan.launched.threadIds[key] ?? "")).toMatchObject({
        rootId: secondRoot.id,
        parentId: secondRoot.id,
      });
    }
    // A retry of the second launch creates nothing.
    await s.service().launch({ planId: "p3", requestId: "r3", brief });
    expect(featureRoots(s)).toHaveLength(2);
  }, 30_000);

  it("U7: a node in the tree spawns stamped children under itself, without counting a wave", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [node("b1")]);
    const first = await s.service().launch({ planId: "p1", requestId: "r1", brief: BRIEF });
    if (first.kind !== "ok" || first.plan.state !== "launched") throw new Error("not launched");
    const rootId = doc(s, s.driverId).featureRootId ?? "";
    const spawner = first.plan.launched.threadIds.b1 ?? "";

    // What the spawner's propose_threads call writes: its nodes default to its own children.
    const propose = createProposePlan({
      projection: s.threads.projection(),
      plans: s.threads.plans(),
    });
    const proposed = await propose({
      callerId: spawner,
      taskId: "spawn",
      toolCallId: "call-spawn",
      threads: [
        {
          title: "Child",
          brief: "Do the child",
          mode: "build",
          owns: ["src/child"],
          accept: ["pnpm test"],
        },
      ],
    });
    if (!proposed.ok) throw new Error(proposed.message);
    const plan = s.threads.plans().get(proposed.result.planId);
    expect(plan?.branches[0]?.parent).toEqual({
      kind: "thread",
      threadId: spawner,
      title: "Node b1",
    });

    const spawned = await s.service().launch({ planId: proposed.result.planId, requestId: "r2" });
    if (spawned.kind !== "ok" || spawned.plan.state !== "launched") {
      throw new Error(`not launched: ${JSON.stringify(spawned)}`);
    }
    const child = doc(s, Object.values(spawned.plan.launched.threadIds)[0] ?? "");
    expect(child).toMatchObject({ rootId, parentId: spawner, autoStart: true });
    expect(child.skills).toEqual({ picked: [], runFirst: [] });
    expect(child.extensions).toEqual([]);
    expect(doc(s, s.driverId).waves).toBe(1);
    expect(featureRoots(s)).toHaveLength(1);
  }, 30_000);

  it("U7: the HEAD's leftover plan launches stamped nodes into its tree, unmarked", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [node("b1")]);
    const first = await s.service().launch({ planId: "p1", requestId: "r1", brief: BRIEF });
    if (first.kind !== "ok" || first.plan.state !== "launched") throw new Error("not launched");
    const rootId = doc(s, s.driverId).featureRootId ?? "";

    // The HEAD proposes follow-up work after the tree-done turn; the user is in that turn.
    const propose = createProposePlan({
      projection: s.threads.projection(),
      plans: s.threads.plans(),
      inUserTurn: async () => true,
    });
    const proposed = await propose({
      callerId: rootId,
      taskId: "leftover",
      toolCallId: "call-leftover",
      threads: [
        {
          title: "Follow-up",
          brief: "Do the follow-up",
          mode: "build",
          owns: ["src/follow"],
          accept: ["pnpm test"],
        },
      ],
    });
    if (!proposed.ok) throw new Error(proposed.message);
    // Leftover work is proposed, not launched: the user approves it on the card.
    expect(s.threads.plans().get(proposed.result.planId)?.autoLaunch).toBeUndefined();

    const launched = await s.service().launch({ planId: proposed.result.planId, requestId: "r2" });
    if (launched.kind !== "ok" || launched.plan.state !== "launched") {
      throw new Error(`not launched: ${JSON.stringify(launched)}`);
    }
    const child = doc(s, Object.values(launched.plan.launched.threadIds)[0] ?? "");
    expect(child).toMatchObject({ rootId, parentId: rootId, autoStart: true });
    expect(child.skills).toEqual({ picked: [], runFirst: [] });
    expect(child.extensions).toEqual([]);
    expect(doc(s, s.driverId).waves).toBe(1);
    expect(featureRoots(s)).toHaveLength(1);
  }, 30_000);

  it("U7: a spawn is marked autoLaunch only when the user is in the spawner's turn", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [node("b1")]);
    const first = await s.service().launch({ planId: "p1", requestId: "r1", brief: BRIEF });
    if (first.kind !== "ok" || first.plan.state !== "launched") throw new Error("not launched");
    const spawner = first.plan.launched.threadIds.b1 ?? "";
    const child = (title: string) => ({
      title,
      brief: `Do ${title}`,
      mode: "build" as const,
      owns: [`src/${title}`],
      accept: ["pnpm test"],
    });

    async function propose(
      callerId: string,
      inTurn: boolean,
      title: string,
      n: number,
      thread: ProposedThread = child(title),
    ) {
      const asked: string[] = [];
      const proposed = await createProposePlan({
        projection: s.threads.projection(),
        plans: s.threads.plans(),
        inUserTurn: async (threadId) => {
          asked.push(threadId);
          return inTurn;
        },
      })({ callerId, taskId: `t${n}`, toolCallId: `call-${n}`, threads: [thread] });
      if (!proposed.ok) throw new Error(proposed.message);
      return {
        plan: s.threads.plans().get(proposed.result.planId),
        asked,
        result: proposed.result,
      };
    }

    const asked = await propose(spawner, true, "a", 1);
    expect(asked.plan?.autoLaunch).toBe(true);
    expect(asked.asked).toEqual([spawner]);
    expect((await propose(spawner, false, "b", 2)).plan?.autoLaunch).toBeUndefined();
    // The driver's own plans are not spawns: they wait on the card even mid-turn.
    expect((await propose(s.driverId, true, "c", 3)).plan?.autoLaunch).toBeUndefined();
    // W12.6: a spawn that breaks a recommendation waits on its card for the user, even mid-turn.
    const { accept: _bar, ...noBar } = child("d");
    const warned = await propose(spawner, true, "d", 4, noBar);
    expect(warned.plan?.autoLaunch).toBeUndefined();
    expect(warned.result.warnings).toEqual([expect.stringContaining('"d" needs accept commands')]);
  }, 30_000);

  it("a launch retried after a crash creates nothing new", async () => {
    const s = await setup();
    await proposePlan(s, "p1", [node("b1"), node("b2", { parent: { kind: "branch", key: "b1" } })]);
    const real = s.threads.branches();
    let calls = 0;
    const crashing: Pick<BranchService, "addBranch"> = {
      async addBranch(input) {
        calls += 1;
        if (calls === 2) throw new Error("crash");
        return real.addBranch(input);
      },
    };
    await expect(
      s.service(crashing).launch({ planId: "p1", requestId: "r1", brief: BRIEF }),
    ).rejects.toThrow("crash");
    const rootId = doc(s, s.driverId).featureRootId;
    expect(doc(s, s.driverId).waves).toBeUndefined();

    const retry = await s.service().launch({ planId: "p1", requestId: "r2", brief: BRIEF });
    expect(retry.kind).toBe("ok");
    expect(featureRoots(s)).toHaveLength(1);
    expect(doc(s, s.driverId).featureRootId).toBe(rootId);
    expect(doc(s, s.driverId).waves).toBe(1);
    const nodes = s.threads
      .projection()
      .threads()
      .filter((t) => t.doc.planId === "p1");
    expect(nodes).toHaveLength(2);

    // A replay of the launched plan changes nothing.
    const replay = await s.service().launch({ planId: "p1", requestId: "r2" });
    expect(replay.kind).toBe("ok");
    expect(doc(s, s.driverId).waves).toBe(1);
  }, 30_000);
});

describe("after: a tree that waits for another (multi-tree Grow FR-W2, FR-W3)", () => {
  async function editRoot(s: Setup, rootId: string, edit: (row: ThreadDoc) => void) {
    const seed = doc(s, rootId);
    await s.server.harness.commit(async (tx) => {
      edit(await tx.doc(ThreadDocs, rootId, seed));
    }, ctx);
    await vi.waitFor(() => expect(doc(s, rootId)).not.toBe(seed));
  }

  async function launchFirst(s: Setup): Promise<string> {
    await proposePlan(s, "a", [node("b1")]);
    const first = await s.service().launch({ planId: "a", requestId: "ra", brief: BRIEF });
    expect(first.kind).toBe("ok");
    return doc(s, s.driverId).featureRootId ?? "";
  }

  const UI = { title: "Search UI", text: "# Search UI" };

  it("refuses while the blocker is pending, then stores the blocker's root in waitsOn", async () => {
    const s = await setup();
    await proposePlan(s, "a", [node("b1")]);
    await proposePlan(s, "b", [node("b1")], ["a"]);
    const early = await s.service().launch({ planId: "b", requestId: "rb", brief: UI });
    expect(early).toEqual({
      kind: "conflict",
      message: 'Launch "Node b1" (a) first: this plan waits for its tree.',
    });
    expect(featureRoots(s)).toHaveLength(0);

    await s.service().launch({ planId: "a", requestId: "ra", brief: BRIEF });
    const aRoot = doc(s, s.driverId).featureRootId ?? "";
    const launched = await s.service().launch({ planId: "b", requestId: "rb", brief: UI });
    expect(launched.kind).toBe("ok");
    const bRoot = featureRoots(s).find((t) => t.id !== aRoot)!;
    expect(bRoot.doc.waitsOn).toEqual([aRoot]);
    // No edge between the trees: B's nodes sit under B's own HEAD.
    const nodes = s.threads
      .projection()
      .threads()
      .filter((t) => t.doc.rootId === bRoot.id && t.doc.kind !== "head");
    expect(nodes.map((t) => t.doc.parentId)).toEqual([bRoot.id]);
  }, 30_000);

  it("leaves a merged blocker out of waitsOn", async () => {
    const s = await setup();
    const aRoot = await launchFirst(s);
    await editRoot(s, aRoot, (row) => {
      row.mergeState = "merged";
    });
    await proposePlan(s, "b", [node("b1")], ["a"]);
    expect((await s.service().launch({ planId: "b", requestId: "rb", brief: UI })).kind).toBe("ok");
    const bRoot = featureRoots(s).find((t) => t.id !== aRoot)!;
    expect(bRoot.doc.waitsOn).toBeUndefined();
  }, 30_000);

  it("refuses a closed or discarded blocker and one from another driver", async () => {
    const s = await setup();
    const aRoot = await launchFirst(s);
    await editRoot(s, aRoot, (row) => {
      row.closed = {
        outcome: "abandoned",
        reason: null,
        at: 2,
        requestId: "close",
        prior: { rootArchived: false, driver: null, tasks: [], autoStart: [] },
      };
    });
    await proposePlan(s, "b", [node("b1")], ["a"]);
    expect(await s.service().launch({ planId: "b", requestId: "rb", brief: UI })).toEqual({
      kind: "conflict",
      message: 'This plan waits for "Faster search" (a), whose tree was closed.',
    });

    await proposePlan(s, "c", [node("b1")]);
    await s.service().discard("c");
    await proposePlan(s, "d", [node("b1")], ["c"]);
    expect(await s.service().launch({ planId: "d", requestId: "rd", brief: UI })).toEqual({
      kind: "conflict",
      message: 'This plan waits for "Node b1" (c), which was discarded.',
    });

    await proposePlan(s, "e", [node("b1")], ["nope"]);
    expect(await s.service().launch({ planId: "e", requestId: "re", brief: UI })).toEqual({
      kind: "conflict",
      message: "after: nope is not a plan of this driver.",
    });
    expect(featureRoots(s)).toHaveLength(1);
  }, 30_000);

  it("propose_threads checks after: only a driver, only its own live plans", async () => {
    const s = await setup();
    const propose = createProposePlan({
      projection: s.threads.projection(),
      plans: s.threads.plans(),
    });
    const threads = [{ title: "UI", brief: "Build the UI", mode: "discuss" as const }];
    await proposePlan(s, "a", [node("b1")]);
    await proposePlan(s, "gone", [node("b1")]);
    await s.service().discard("gone");
    const call = (callerId: string, after: string[], taskId: string) =>
      propose({ callerId, taskId, toolCallId: `call-${taskId}`, threads, after });

    expect(await call(s.driverId, ["a", "a"], "t1")).toMatchObject({ ok: true });
    expect(s.threads.plans().get("plan-t1")?.after).toEqual(["a"]);
    expect(await call(s.driverId, ["zzz"], "t2")).toMatchObject({
      ok: false,
      message: expect.stringContaining("after: zzz is not one of your plans"),
    });
    expect(await call(s.driverId, ["gone"], "t3")).toMatchObject({
      ok: false,
      message: expect.stringContaining("was discarded"),
    });
    const aRoot = await (async () => {
      await s.service().launch({ planId: "a", requestId: "ra", brief: BRIEF });
      return doc(s, s.driverId).featureRootId ?? "";
    })();
    expect(await call(aRoot, ["a"], "t4")).toMatchObject({
      ok: false,
      message: "Only a Grow driver's plan can use after. Inside a tree, use dependsOn.",
    });
  }, 30_000);
});
