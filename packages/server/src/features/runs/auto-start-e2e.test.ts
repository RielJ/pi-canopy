/**
 * FR-12a auto-start end to end: the boot pass starts a Ready thread once, and a launched plan's
 * branches (W12.2, `autoStart: true`) each start exactly once, a dependent branch only after its
 * dependency is Done. The start message is a pointer; the brief rides once, in `canopy_context`
 * (node context rec #1). Real server and Harness on temp SQLite with the scripted faux provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  PlanResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { PlanBranch } from "@pi-canopy/shared/threads/plan";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_START_MESSAGE } from "@/features/threads/lifecycle/auto-start";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-auto-start-e2e-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(
  options: { withRuns?: boolean; withPlans?: boolean; needsYouMode?: "text" | "ask_user" } = {},
) {
  const booted = await bootRunsServer({ dir, provider: provider.provider, ...options });
  open.push(booted);
  return booted;
}

async function close(booted: RunsServer): Promise<void> {
  open.splice(open.indexOf(booted), 1);
  await booted.server.close();
}

let requests = 0;
function rid(): string {
  requests += 1;
  return `req-${requests}`;
}

function lastUserText(request: CapturedRequest): string | undefined {
  return request.messages
    .flatMap((m) => {
      if (m.role !== "user") return [];
      if (typeof m.content === "string") return [m.content];
      return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
    })
    .at(-1);
}

/** True when `request` belongs to the node whose brief is `brief`: its `canopy_context` says so. */
function carriesBrief(request: CapturedRequest, brief: string): boolean {
  return request.messages.some(
    (m) => m.role === "system" && m.sections?.canopy_context?.includes(`Brief: ${brief}`) === true,
  );
}

/**
 * The requests whose newest user message is `text`, or, for a brief, the auto-start pointer sent
 * to the node with that brief.
 */
function requestsFor(text: string): CapturedRequest[] {
  return provider.requests.filter((request) => {
    const last = lastUserText(request);
    return last === text || (last === AUTO_START_MESSAGE && carriesBrief(request, text));
  });
}

/**
 * How many times the node with `brief` was started: the most auto-start pointers any one of its
 * requests carries. A second send can join the same request (a busy steer), so counting requests
 * alone would miss it.
 */
function timesSent(brief: string): number {
  return Math.max(
    0,
    ...provider.requests
      .filter((request) => carriesBrief(request, brief))
      .map(
        (request) =>
          request.messages.filter(
            (m) =>
              m.role === "user" &&
              (typeof m.content === "string"
                ? m.content
                : m.content
                    .flatMap((part) => (part.type === "text" ? [part.text] : []))
                    .join("")) === AUTO_START_MESSAGE,
          ).length,
      ),
  );
}

/** How many times `text` appears anywhere in `request`'s messages. */
function occurrences(request: CapturedRequest, text: string): number {
  return JSON.stringify(request.messages).split(text).length - 1;
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

/** A root that answered its first message. */
async function root(booted: RunsServer): Promise<string> {
  provider.enqueue(answer("root answer"));
  const res = await callApi(booted, "POST", "/roots", {
    requestId: rid(),
    title: "Root",
    repoPath: repo.path,
    message: "start",
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  await vi.waitFor(() => expect(requestsFor("start")).toHaveLength(1));
  await waitIdle(booted, rootId);
  return rootId;
}

async function commitRow(
  booted: RunsServer,
  threadId: string,
  change: (row: { autoStart?: boolean; lifecycle: string }) => void,
): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  await booted.server.harness.commit(async (tx) => {
    change(await tx.doc(ThreadDocs, threadId, thread.doc));
  }, ctx);
}

/** Make a projection change unrelated to auto-start, so the watcher runs another pass. */
async function nudge(booted: RunsServer, threadId: string): Promise<void> {
  const res = await callApi(booted, "PATCH", `/threads/${threadId}`, {
    requestId: rid(),
    title: `Renamed ${rid()}`,
  });
  expect(res.status).toBe(200);
}

describe("auto-start at boot (FR-12a)", () => {
  it("a server that boots with a Ready autoStart thread sends its brief once", async () => {
    // Boot 1 (runs on): a root and a Ready discuss branch, no autoStart yet.
    const first = await boot();
    const rootId = await root(first);
    const created = await callApi(first, "POST", `/threads/${rootId}/branches`, {
      requestId: rid(),
      mode: "discuss",
      title: "Cache",
      brief: "Pick a cache.",
    });
    expect(created.status).toBe(201);
    const branchId = CreatedThreadResponseSchema.parse(created.json).threadId;
    expect(first.threads.projection().status(branchId)?.kind).toBe("ready");
    await close(first);

    // Boot 2 (no runs feature, so no watcher): set autoStart while nothing can act on it.
    const offline = await boot({ withRuns: false });
    await commitRow(offline, branchId, (row) => {
      row.autoStart = true;
    });
    await close(offline);
    expect(requestsFor("Pick a cache.")).toHaveLength(0);

    // Boot 3: the boot pass starts the thread.
    provider.enqueue(answer("on it"));
    const booted = await boot();
    await vi.waitFor(() => expect(requestsFor("Pick a cache.")).toHaveLength(1), {
      timeout: 10_000,
    });
    // Node context rec #1: the first request carries the brief once, in canopy_context only.
    expect(occurrences(requestsFor("Pick a cache.")[0]!, "Pick a cache.")).toBe(1);
    await waitIdle(booted, branchId);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.thread(branchId)?.doc.autoStart).toBeUndefined());
    expect(projection.thread(branchId)?.doc.lifecycle).toBe("active");

    // Later passes and another boot send nothing more.
    await nudge(booted, branchId);
    await close(booted);
    const again = await boot();
    await nudge(again, branchId);
    await waitIdle(again, branchId);
    expect(requestsFor("Pick a cache.")).toHaveLength(1);
    expect(timesSent("Pick a cache.")).toBe(1);
  });
});

describe("plan Launch to auto-start (W12.2, FR-12a)", () => {
  function branch(key: string, extra: Partial<PlanBranch> = {}): PlanBranch {
    return {
      key,
      title: `Branch ${key}`,
      brief: `Do ${key}.`,
      mode: "discuss",
      dependsOn: [],
      tags: [],
      ...extra,
    };
  }

  it("sends each Ready branch's brief once; a dependent branch waits until its dependency is Done", async () => {
    const booted = await boot({ withPlans: true });
    const rootId = await root(booted);
    await booted.threads.plans().create({
      id: "plan-1",
      threadId: rootId,
      toolCallId: "call-plan-1",
      taskId: "task-plan-1",
      branches: [
        branch("schema"),
        branch("cache"),
        branch("api", { dependsOn: [{ kind: "branch", key: "schema" }] }),
      ],
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
    });

    // Two Ready branches start; their answers are queued before Launch.
    provider.enqueue(answer("first answer"), answer("second answer"));
    const res = await callApi(booted, "POST", "/plans/plan-1/launch", { requestId: rid() });
    expect(res.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(res.json);
    if (plan.state !== "launched") throw new Error(`plan is ${plan.state}`);
    const [schemaId, cacheId, apiId] = plan.branches.map((b) => b.thread?.id);
    if (schemaId === undefined || cacheId === undefined || apiId === undefined) {
      throw new Error("a branch has no thread");
    }

    await vi.waitFor(
      () => {
        expect(requestsFor("Do schema.")).toHaveLength(1);
        expect(requestsFor("Do cache.")).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    await waitIdle(booted, schemaId);
    await waitIdle(booted, cacheId);
    const projection = booted.threads.projection();
    await vi.waitFor(() => {
      expect(projection.thread(schemaId)?.doc.autoStart).toBeUndefined();
      expect(projection.thread(cacheId)?.doc.autoStart).toBeUndefined();
    });

    // The api branch waits on schema, which ran but is not Done.
    expect(projection.status(apiId)?.kind).toBe("waiting_on_sibling");
    expect(projection.thread(apiId)?.doc.autoStart).toBe(true);
    await nudge(booted, apiId);
    expect(requestsFor("Do api.")).toHaveLength(0);

    provider.enqueue(answer("api answer"));
    await commitRow(booted, schemaId, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(requestsFor("Do api.")).toHaveLength(1), { timeout: 10_000 });
    await waitIdle(booted, apiId);
    await vi.waitFor(() => expect(projection.thread(apiId)?.doc.autoStart).toBeUndefined());

    // More passes send nothing more.
    await nudge(booted, cacheId);
    await nudge(booted, apiId);
    for (const id of [schemaId, cacheId, apiId]) await waitIdle(booted, id);
    expect(requestsFor("Do schema.")).toHaveLength(1);
    expect(requestsFor("Do cache.")).toHaveLength(1);
    expect(requestsFor("Do api.")).toHaveLength(1);
    for (const text of ["Do schema.", "Do cache.", "Do api."]) expect(timesSent(text)).toBe(1);
  });

  it("a discuss node under a build node waits for it, then starts when it is Done (FR-P1)", async () => {
    const booted = await boot({ withPlans: true, needsYouMode: "text" });
    const rootId = await root(booted);
    await booted.threads.plans().create({
      id: "plan-3",
      threadId: rootId,
      toolCallId: "call-plan-3",
      taskId: "task-plan-3",
      branches: [
        branch("mockups", { mode: "build", owns: ["mockups"], accept: ["true"] }),
        branch("decide", { parent: { kind: "branch", key: "mockups" } }),
      ],
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
    });
    provider.enqueue(answer("mockups answer"));
    const res = await callApi(booted, "POST", "/plans/plan-3/launch", { requestId: rid() });
    expect(res.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(res.json);
    if (plan.state !== "launched") throw new Error(`plan is ${plan.state}`);
    const [buildId, decideId] = plan.branches.map((b) => b.thread?.id);
    if (buildId === undefined || decideId === undefined) throw new Error("a branch has no thread");
    const projection = booted.threads.projection();
    expect(projection.thread(decideId)?.doc.parentId).toBe(buildId);
    expect(projection.thread(decideId)?.doc.dependsOn).toEqual([buildId]);
    await vi.waitFor(() => expect(requestsFor("Do mockups.")).toHaveLength(1), { timeout: 10_000 });
    await waitIdle(booted, buildId);
    await nudge(booted, decideId);
    expect(projection.status(decideId)?.kind).toBe("waiting_on_sibling");
    expect(requestsFor("Do decide.")).toHaveLength(0);

    provider.enqueue(answer("decide answer"));
    await commitRow(booted, buildId, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(requestsFor("Do decide.")).toHaveLength(1), { timeout: 10_000 });
    await waitIdle(booted, decideId);
    expect(timesSent("Do decide.")).toBe(1);
  });

  it("a waiting branch that answered an ask early still waits, then starts when its dependency is Done", async () => {
    // Tree 4428: another node's ask ran one turn in a draft whose dependency was still building.
    // The draft showed Needs you, and auto-start never sent its brief when the dependency finished.
    // `text` is the app's default Needs-you mode: a finished turn sets `turn_finished`.
    const booted = await boot({ withPlans: true, needsYouMode: "text" });
    const rootId = await root(booted);
    await booted.threads.plans().create({
      id: "plan-2",
      threadId: rootId,
      toolCallId: "call-plan-2",
      taskId: "task-plan-2",
      branches: [
        branch("schema"),
        branch("api", { dependsOn: [{ kind: "branch", key: "schema" }] }),
      ],
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
    });
    provider.enqueue(answer("schema answer"));
    const res = await callApi(booted, "POST", "/plans/plan-2/launch", { requestId: rid() });
    expect(res.status).toBe(200);
    const { plan } = PlanResponseSchema.parse(res.json);
    if (plan.state !== "launched") throw new Error(`plan is ${plan.state}`);
    const [schemaId, apiId] = plan.branches.map((b) => b.thread?.id);
    if (schemaId === undefined || apiId === undefined) throw new Error("a branch has no thread");
    await vi.waitFor(() => expect(requestsFor("Do schema.")).toHaveLength(1), { timeout: 10_000 });
    await waitIdle(booted, schemaId);
    const projection = booted.threads.projection();

    // An ask lands in the waiting draft the way `messaging.post` submits it, and runs one turn.
    const api = projection.thread(apiId);
    if (api === undefined) throw new Error("no api thread");
    const conversation = await booted.server.harness.conversation(api.conversationId, ctx);
    if (conversation === undefined) throw new Error("no api conversation");
    provider.enqueue(answer("Holding the reply until my dependency is Done."));
    await booted.server.harness.commit(async (tx) => {
      await conversation.submit(tx, {
        type: "input",
        content: "[Question from a node] Which files did you write?",
        whenBusy: "steer",
        onAbort: "keep",
        requestId: "ask:early",
      });
    }, ctx);
    await vi.waitFor(
      () =>
        expect(requestsFor("[Question from a node] Which files did you write?")).toHaveLength(1),
      { timeout: 10_000 },
    );
    await waitIdle(booted, apiId);
    await nudge(booted, apiId);
    expect(projection.thread(apiId)?.doc.lifecycle).toBe("draft");
    expect(projection.status(apiId)?.kind).toBe("waiting_on_sibling");
    expect(requestsFor("Do api.")).toHaveLength(0);

    provider.enqueue(answer("api answer"));
    await commitRow(booted, schemaId, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(requestsFor("Do api.")).toHaveLength(1), { timeout: 10_000 });
    await waitIdle(booted, apiId);
    await vi.waitFor(() => expect(projection.thread(apiId)?.doc.autoStart).toBeUndefined());
    expect(timesSent("Do api.")).toBe(1);
  });
});
