/**
 * W12 plan routes: `GET /threads/:id/plans`, `PUT /plans/:id`, `POST /plans/:id/launch`,
 * `/discard` and `/restore`. A real server on temp SQLite; plans are seeded through the store, as
 * `propose_threads` writes them.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  apiRoutes,
  ApiErrorSchema,
  CreateRootResponseSchema,
  ListPlansResponseSchema,
  PlanResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CanopyServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import {
  appendUserMessage,
  conversationIdOf,
  createTestRepo,
  type TestRepo,
} from "@/features/threads/testing";
import { ForksDocs } from "@/features/threads/thread-docs";
import { createPlansFeature, type PlansFeature } from "./feature";
import { launchRequestId } from "./plan-service";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-plans-")));
  repo = await createTestRepo(join(dir, "repo"));
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

type Booted = {
  server: CanopyServer;
  threads: ThreadsFeature;
  plans: PlansFeature;
  token: string;
};

/**
 * Stands in for the runs feature's send route, after the plans feature as in `run-server.ts`:
 * answers 202, or 409 for the text "busy".
 */
const stubSend: ServerFeature = {
  name: "stub-send",
  routes({ api }) {
    api.post(apiRoutes.sendMessage.path, async (c) => {
      const { text } = z.object({ text: z.string() }).parse(await c.req.json());
      return text === "busy"
        ? c.json({ error: { code: "conflict", message: "busy" } }, 409)
        : c.json({ ok: true }, 202);
    });
  },
};

async function boot(): Promise<Booted> {
  const threads = createThreadsFeature();
  const plans = createPlansFeature({ threads });
  const server = await bootTestServer({
    dir,
    features: [modelsFeature, threads, plans, stubSend],
  });
  open.push(server);
  const { token } = await pair(server);
  return { server, threads, plans, token };
}

async function call(
  { server, token }: Booted,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json() };
}

/** A root with one entry, so branches can be added to it. */
async function root(booted: Booted, title = "Root"): Promise<string> {
  const res = await call(booted, "POST", "/roots", {
    requestId: `root-${title}`,
    title,
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const conversationId = await conversationIdOf(booted.server.harness, rootId);
  await appendUserMessage({
    harness: booted.server.harness,
    conversationId,
    text: "hi",
    timestamp: 1000,
  });
  return rootId;
}

function branch(key: string, extra: Partial<PlanBranch> = {}): PlanBranch {
  const mode = extra.mode ?? "build";
  return {
    key,
    title: `Branch ${key}`,
    brief: `Do ${key}`,
    mode,
    dependsOn: [],
    tags: [],
    // Thread-structure FR-P2 and K3: build nodes own disjoint paths and have an acceptance bar,
    // so the plan has no warnings and Launch needs no confirmation (W12.6).
    ...(mode === "build" ? { owns: [`src/${key}`], accept: ["pnpm test"] } : {}),
    ...extra,
  };
}

async function seedPlan(
  booted: Booted,
  threadId: string,
  branches: PlanBranch[],
  id = "plan-1",
): Promise<Plan> {
  return booted.threads.plans().create({
    id,
    threadId,
    toolCallId: `call-${id}`,
    taskId: `task-${id}`,
    branches,
    createdAt: 1,
    updatedAt: 1,
    state: "pending",
  });
}

function errorOf(res: { status: number; json: unknown }) {
  return { status: res.status, code: ApiErrorSchema.parse(res.json).error.code };
}

describe("GET /threads/:id/plans", () => {
  it("lists the thread's plans with thread dependencies resolved, null when unknown", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    await seedPlan(booted, rootId, [
      branch("b1", { dependsOn: [{ kind: "thread", threadId: rootId }] }),
      branch("b2", {
        dependsOn: [
          { kind: "branch", key: "b1" },
          { kind: "thread", threadId: "424242" },
        ],
      }),
    ]);
    const res = await call(booted, "GET", `/threads/${rootId}/plans`);
    expect(res.status).toBe(200);
    const [plan] = ListPlansResponseSchema.parse(res.json).plans;
    expect(plan).toMatchObject({ id: "plan-1", state: "pending", toolCallId: "call-plan-1" });
    expect(plan?.branches[0]?.dependsOn).toEqual([
      { kind: "thread", threadId: rootId, shortId: expect.any(String), title: "Root" },
    ]);
    expect(plan?.branches[1]?.dependsOn).toEqual([
      { kind: "branch", key: "b1" },
      { kind: "thread", threadId: "424242", shortId: null, title: null },
    ]);
    expect(errorOf(await call(booted, "GET", "/threads/424242/plans"))).toEqual({
      status: 404,
      code: "not_found",
    });
  });
});

describe("PUT /plans/:id, discard and restore", () => {
  it("edits a pending plan, normalises tags, and refuses a thread of another root", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const otherRoot = await root(booted, "Other");
    await seedPlan(booted, rootId, [branch("b1")]);
    const edited = await call(booted, "PUT", "/plans/plan-1", {
      requestId: "e1",
      branches: [
        branch("b1", { title: "Renamed", tags: ["Data Layer"] }),
        branch("x2", { mode: "discuss", dependsOn: [{ kind: "branch", key: "b1" }] }),
      ],
    });
    expect(edited.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(edited.json);
    expect(plan.state).toBe("pending");
    expect(plan.branches.map((b) => [b.key, b.title, b.tags])).toEqual([
      ["b1", "Renamed", ["data-layer"]],
      ["x2", "Branch x2", []],
    ]);
    expect(booted.threads.plans().get("plan-1")?.branches).toHaveLength(2);

    const foreign = await call(booted, "PUT", "/plans/plan-1", {
      requestId: "e2",
      branches: [branch("b1", { dependsOn: [{ kind: "thread", threadId: otherRoot }] })],
    });
    expect(errorOf(foreign)).toEqual({ status: 409, code: "conflict" });
    const cycle = await call(booted, "PUT", "/plans/plan-1", {
      requestId: "e3",
      branches: [
        branch("b1", { dependsOn: [{ kind: "branch", key: "b2" }] }),
        branch("b2", { dependsOn: [{ kind: "branch", key: "b1" }] }),
      ],
    });
    expect(errorOf(cycle)).toEqual({ status: 400, code: "bad_request" });
    expect(
      errorOf(
        await call(booted, "PUT", "/plans/nope", { requestId: "e4", branches: [branch("b1")] }),
      ),
    ).toEqual({
      status: 404,
      code: "not_found",
    });
  });

  it("NC6: Edit plan keeps a branch's attachment refs by key and ignores any the client sends", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const ref = (sha: string) => ({ path: "f.ts", from: 1, to: 2, lines: 2, sha });
    const kept = ref("a".repeat(64));
    await seedPlan(booted, rootId, [branch("b1", { attached: [kept] }), branch("b2")]);
    const edited = await call(booted, "PUT", "/plans/plan-1", {
      requestId: "e1",
      branches: [
        // The client has no `attached` for b1 (its Edit plan form drops it); b2 tries to add one.
        branch("b1", { brief: "A rewritten brief" }),
        branch("b2", { attached: [ref("b".repeat(64))] }),
      ],
    });
    expect(edited.status).toBe(200);
    const stored = booted.threads.plans().get("plan-1")?.branches;
    expect(stored?.[0]?.attached).toEqual([kept]);
    expect(stored?.[1]).not.toHaveProperty("attached");
  });

  it("F52: keeps parent, skills, runFirst and extensions as sent, with thread parent titles from the server", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    await seedPlan(booted, rootId, [
      branch("b1", { skills: ["tdd"], extensions: ["npm:pi-lens"] }),
      branch("b2"),
    ]);
    const sent: PlanBranch[] = [
      // A discuss sub-head: only the HEAD or a discuss node may have children (FR-P1).
      branch("b1", {
        mode: "discuss",
        parent: { kind: "thread", threadId: rootId, title: "Stale name" },
        skills: ["tdd", "design"],
        runFirst: ["tdd"],
        extensions: ["npm:pi-lens"],
      }),
      branch("b2", { parent: { kind: "branch", key: "b1" }, skills: [] }),
      branch("b3", { parent: { kind: "thread", threadId: rootId } }),
      branch("b4", { parent: { kind: "head" } }),
    ];
    const res = await call(booted, "PUT", "/plans/plan-1", { requestId: "e1", branches: sent });
    expect(res.status).toBe(200);
    const rootParent = { kind: "thread", threadId: rootId, title: "Root" } as const;
    const expected: PlanBranch[] = sent.map((sentBranch) =>
      sentBranch.parent?.kind === "thread" ? { ...sentBranch, parent: rootParent } : sentBranch,
    );
    expect(booted.threads.plans().get("plan-1")?.branches).toEqual(expected);
    const carried = ({ parent, skills, runFirst, extensions }: PlanBranch) => ({
      parent,
      skills,
      runFirst,
      extensions,
    });
    const { plan } = PlanResponseSchema.parse(res.json);
    expect(plan.branches.map(carried)).toEqual(expected.map(carried));

    // Branches are replaced whole: a field the request leaves out is gone.
    const bare = await call(booted, "PUT", "/plans/plan-1", {
      requestId: "e2",
      branches: [branch("b1")],
    });
    expect(bare.status).toBe(200);
    expect(booted.threads.plans().get("plan-1")?.branches).toEqual([branch("b1")]);
  });

  it("discards and restores, each a no-op when repeated; a discarded plan cannot be edited", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    await seedPlan(booted, rootId, [branch("b1"), branch("b2")]);
    const stateAfter = async (path: string) => {
      const res = await call(booted, "POST", path, { requestId: `r-${path}` });
      expect(res.status).toBe(200);
      return PlanResponseSchema.parse(res.json).plan.state;
    };
    expect(await stateAfter("/plans/plan-1/discard")).toBe("discarded");
    expect(await stateAfter("/plans/plan-1/discard")).toBe("discarded");
    const edit = await call(booted, "PUT", "/plans/plan-1", {
      requestId: "e1",
      branches: [branch("b1")],
    });
    expect(errorOf(edit)).toEqual({ status: 409, code: "conflict" });
    const launch = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l1" });
    expect(errorOf(launch)).toEqual({ status: 409, code: "conflict" });
    expect(await stateAfter("/plans/plan-1/restore")).toBe("pending");
    expect(await stateAfter("/plans/plan-1/restore")).toBe("pending");
    expect(booted.threads.plans().get("plan-1")?.branches).toHaveLength(2);
  });
});

describe("POST /plans/:id/launch (W12.2)", () => {
  it("creates every branch in the open group with tags, autoStart, planId and mapped dependencies", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    // b1 depends on b2: Launch must create b2 first.
    await seedPlan(booted, rootId, [
      branch("b1", {
        tags: ["api"],
        dependsOn: [
          { kind: "branch", key: "b2" },
          { kind: "thread", threadId: rootId },
        ],
      }),
      branch("b2", { mode: "discuss", tags: ["db"] }),
    ]);
    const res = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l1" });
    expect(res.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(res.json);
    if (plan.state !== "launched") throw new Error(`plan is ${plan.state}`);
    const [b1, b2] = plan.branches.map((b) => b.thread?.id);
    if (b1 === undefined || b2 === undefined) throw new Error("a branch has no thread");
    expect(plan.branches.map((b) => b.thread?.rootId)).toEqual([rootId, rootId]);
    expect(plan.branches.map((b) => b.thread?.status.kind)).toEqual([
      "waiting_on_sibling",
      "ready",
    ]);
    const projection = booted.threads.projection();
    expect(projection.thread(b1)?.doc).toMatchObject({
      kind: "side_quest",
      parentId: rootId,
      title: "Branch b1",
      brief: "Do b1",
      mode: "build",
      tags: ["api"],
      autoStart: true,
      planId: "plan-1",
      dependsOn: [b2, rootId],
    });
    expect(projection.thread(b2)?.doc).toMatchObject({
      mode: "discuss",
      tags: ["db"],
      autoStart: true,
      planId: "plan-1",
      dependsOn: [],
    });
    const conversationId = await conversationIdOf(booted.server.harness, rootId);
    const forks = await booted.server.harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups).toHaveLength(1);
    expect(forks?.groups[0]?.branchIds).toEqual([b2, b1]);
    expect(booted.threads.plans().get("plan-1")).toMatchObject({
      state: "launched",
      launched: { requestId: "l1", threadIds: { b1, b2 } },
    });

    // The same requestId returns the first result; another one is refused.
    const again = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l1" });
    expect(again.status).toBe(200);
    expect(PlanResponseSchema.parse(again.json).plan).toEqual(plan);
    for (const [path, body] of [
      ["/plans/plan-1/launch", { requestId: "l2" }],
      ["/plans/plan-1/discard", { requestId: "d1" }],
      ["/plans/plan-1/restore", { requestId: "r1" }],
    ] as const) {
      expect(errorOf(await call(booted, "POST", path, body))).toEqual({
        status: 409,
        code: "plan_launched",
      });
    }
    expect(
      errorOf(
        await call(booted, "PUT", "/plans/plan-1", { requestId: "e", branches: [branch("b1")] }),
      ),
    ).toEqual({ status: 409, code: "plan_launched" });
    expect(projection.threads()).toHaveLength(3);
  });

  it("a launch in a plain root promotes it and stamps every node (tree-roles FR-R2, FR-R8)", async () => {
    const booted = await boot();
    const rootId = await root(booted, "Fix login");
    await seedPlan(booted, rootId, [
      branch("b1", { model: "small", skills: ["tdd"] }),
      branch("b2", { mode: "discuss" }),
    ]);
    const res = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l1" });
    expect(res.status).toBe(200);
    const projection = booted.threads.projection();
    expect(projection.thread(rootId)?.doc).toMatchObject({
      lead: "head",
      featureBranch: "canopy/feat-fix-login",
    });
    const launched = booted.threads.plans().get("plan-1");
    if (launched?.state !== "launched") throw new Error("plan not launched");
    const [b1, b2] = ["b1", "b2"].map(
      (key) => projection.thread(launched.launched.threadIds[key] ?? "")?.doc,
    );
    expect(b1).toMatchObject({ autoStart: true, modelTier: "small" });
    expect(b1?.skills?.picked).toEqual(["tdd"]);
    expect(b2?.skills).toBeDefined();
  });

  it("nests branches under their parent; a build parent becomes the dependency (thread-structure FR-P1)", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    await seedPlan(booted, rootId, [
      branch("area", { mode: "discuss" }),
      branch("api", { parent: { kind: "branch", key: "area" } }),
      branch("ui", { parent: { kind: "branch", key: "api" } }),
      branch("docs", { mode: "discuss", parent: { kind: "branch", key: "area" } }),
    ]);
    // W12.6: a Discuss node under a Discuss sub-head breaks a recommendation, so the card lists it
    // and Launch refuses until the user launches anyway.
    const listed = await call(booted, "GET", `/threads/${rootId}/plans`);
    const [card] = ListPlansResponseSchema.parse(listed.json).plans;
    const warnings = card?.state === "pending" ? (card.warnings ?? []) : [];
    expect(warnings).toEqual([expect.stringContaining('discuss node "Branch docs"')]);
    const refused = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l0" });
    expect(errorOf(refused)).toEqual({ status: 409, code: "conflict" });
    expect(booted.threads.plans().get("plan-1")?.state).toBe("pending");
    const res = await call(booted, "POST", "/plans/plan-1/launch", {
      requestId: "l1",
      confirmedWarnings: warnings,
    });
    expect(res.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(res.json);
    if (plan.state !== "launched") throw new Error(`plan is ${plan.state}`);
    const [area, api, ui, docs] = plan.branches.map((b) => b.thread?.id);
    if (area === undefined || api === undefined || ui === undefined || docs === undefined) {
      throw new Error("a branch has no thread");
    }
    const doc = (id: string) => booted.threads.projection().thread(id)?.doc;
    expect(doc(area)).toMatchObject({ parentId: rootId, dependsOn: [] });
    expect(doc(api)).toMatchObject({ parentId: area, dependsOn: [] });
    expect(doc(ui)).toMatchObject({ parentId: api, dependsOn: [api] });
    expect(doc(docs)).toMatchObject({ parentId: area, dependsOn: [] });
    // The Discuss sub-head waits on its group; the Build parent is Ready, its child waits on it.
    expect(plan.branches.map((b) => b.thread?.status.kind)).toEqual([
      "waiting",
      "ready",
      "waiting_on_sibling",
      "ready",
    ]);
  });

  it("a fan-in node waits on its build parent and every sibling it lists in dependsOn", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const under = { parent: { kind: "branch", key: "s0" } } as const;
    await seedPlan(booted, rootId, [
      branch("s0"),
      branch("t12", under),
      branch("t17", under),
      branch("t18", under),
      branch("t14", {
        ...under,
        dependsOn: [
          { kind: "branch", key: "t12" },
          { kind: "branch", key: "t17" },
          { kind: "branch", key: "t18" },
        ],
      }),
    ]);
    const res = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l1" });
    expect(res.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(res.json);
    if (plan.state !== "launched") throw new Error(`plan is ${plan.state}`);
    const [s0, t12, t17, t18, t14] = plan.branches.map((b) => b.thread?.id ?? "");
    const doc = (id: string | undefined) => booted.threads.projection().thread(id ?? "")?.doc;
    expect(doc(t12)).toMatchObject({ parentId: s0, dependsOn: [s0] });
    expect(doc(t14)).toMatchObject({ parentId: s0, dependsOn: [s0, t12, t17, t18] });
  });

  it("finishes a launch that stopped halfway without duplicating the branch it made", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    await seedPlan(booted, rootId, [
      branch("b1"),
      branch("b2", { dependsOn: [{ kind: "branch", key: "b1" }] }),
    ]);
    // The first launch created b1, then the server stopped before b2.
    const half = await booted.threads.branches().addBranch({
      parentId: rootId,
      requestId: launchRequestId("plan-1", "b1"),
      title: "Branch b1",
      brief: "Do b1",
      mode: "build",
      autoStart: true,
      planId: "plan-1",
    });
    if (half.kind !== "created") throw new Error(`addBranch: ${half.kind}`);

    const res = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "retry" });
    expect(res.status).toBe(200);
    const stored = booted.threads.plans().get("plan-1");
    if (stored?.state !== "launched") throw new Error("not launched");
    expect(stored.launched.threadIds.b1).toBe(half.threadId);
    const b2 = stored.launched.threadIds.b2 ?? "";
    expect(booted.threads.projection().thread(b2)?.doc.dependsOn).toEqual([half.threadId]);
    expect(booted.threads.projection().threads()).toHaveLength(3);
  });

  it("refuses a plan whose thread dependency is gone, and creates nothing", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    await seedPlan(booted, rootId, [
      branch("b1"),
      branch("b2", { dependsOn: [{ kind: "thread", threadId: "424242" }] }),
    ]);
    const res = await call(booted, "POST", "/plans/plan-1/launch", { requestId: "l1" });
    expect(errorOf(res)).toEqual({ status: 409, code: "conflict" });
    expect(booted.threads.plans().get("plan-1")?.state).toBe("pending");
    expect(booted.threads.projection().threads()).toHaveLength(1);
    expect(errorOf(await call(booted, "POST", "/plans/nope/launch", { requestId: "l2" }))).toEqual({
      status: 404,
      code: "not_found",
    });
  });
});

describe("a follow-up message", () => {
  it("discards the thread's pending proposal, leaves a spawn, and does nothing when refused", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const otherRoot = await root(booted, "Other");
    const plans = booted.threads.plans();
    await seedPlan(booted, rootId, [branch("b1")], "plan-card");
    await plans.create({
      id: "plan-spawn",
      threadId: rootId,
      toolCallId: "call-plan-spawn",
      taskId: "task-plan-spawn",
      branches: [branch("b2")],
      autoLaunch: true,
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
    });
    await seedPlan(booted, otherRoot, [branch("b3")], "plan-other");
    const send = (threadId: string, text: string) =>
      call(booted, "POST", `/threads/${threadId}/messages`, { requestId: `r-${text}`, text });

    expect((await send(rootId, "busy")).status).toBe(409);
    expect(plans.get("plan-card")?.state).toBe("pending");

    expect((await send(rootId, "Make b1 smaller")).status).toBe(202);
    expect({
      card: plans.get("plan-card")?.state,
      spawn: plans.get("plan-spawn")?.state,
      other: plans.get("plan-other")?.state,
    }).toEqual({ card: "discarded", spawn: "pending", other: "pending" });

    // Restore brings it back, as after a Discard click.
    expect(
      (await call(booted, "POST", "/plans/plan-card/restore", { requestId: "r-restore" })).status,
    ).toBe(200);
    expect(plans.get("plan-card")?.state).toBe("pending");
  });
});

describe("runEnded (tree workflow U7)", () => {
  it("launches the thread's pending plans marked autoLaunch, once, and leaves the rest", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const plans = booted.threads.plans();
    await plans.create({
      id: "plan-auto",
      threadId: rootId,
      toolCallId: "call-plan-auto",
      taskId: "task-plan-auto",
      branches: [branch("b1")],
      autoLaunch: true,
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
    });
    await seedPlan(booted, rootId, [branch("b2")], "plan-card");

    booted.plans.runEnded(rootId);
    await vi.waitFor(() => expect(plans.get("plan-auto")?.state).toBe("launched"), {
      timeout: 10_000,
    });
    expect(plans.get("plan-card")?.state).toBe("pending");

    const count = () =>
      booted.threads
        .projection()
        .threads()
        .filter((t) => t.doc.planId === "plan-auto").length;
    expect(count()).toBe(1);
    booted.plans.runEnded(rootId);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(count()).toBe(1);
  }, 30_000);
});
