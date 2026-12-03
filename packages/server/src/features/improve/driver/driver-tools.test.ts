/**
 * LF.10 driver tools and routes (FR-I5, FR-I11, FR-I13): real server and Harness on temp SQLite,
 * the scripted faux provider, a temp git repository registered as a project, and the driver
 * extension installed by the test server (the run-server wiring is the orchestrator's).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-ai";
import { ApiErrorSchema } from "@pi-canopy/shared/api/endpoints";
import {
  LAUNCH_PLAN_TOOL_NAME,
  LaunchPlanResultSchema,
  PROPOSE_COMPLETE_TOOL_NAME,
  PROPOSE_THREADS_TOOL_NAME,
  WRITE_SUMMARY_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import { renderHandoff } from "@pi-canopy/shared/threads/handoff";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURE_BRIEF_ENTRY } from "@/features/feature-roots/launch/feature-launch";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  COMPLETION_PROMPT,
  DRIVER_COMPLETION_PROMPT,
} from "@/features/threads/lifecycle/lifecycle";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  type CapturedRequest,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { DRIVER_SECTION_KEY } from "./driver";
import { completeInProcess } from "./driver-feature";
import { HEAD_MARKS_DONE, NO_APPROVAL, NO_HANDOFF } from "./driver-tools";
import { driverTreesOf } from "@/features/feature-roots/driver-trees";
import {
  bootDriverServer,
  conversationOf,
  type DriverServer,
  featureNodes,
  HANDOFF,
  launchCall,
  PROPOSAL,
  StartResponseSchema,
  startDriver,
} from "./testing/driver-server";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
const open: DriverServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-driver-tools-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<DriverServer> {
  const booted = await bootDriverServer({ dir, provider: provider.provider });
  open.push(booted);
  return booted;
}

async function idle(booted: DriverServer, threadId: string) {
  const conversation = await conversationOf(booted, threadId);
  await vi.waitFor(async () => {
    await conversation.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation.waitForIdle(ctx);
}

/** The section text in effect for a request: the newest system patch that names `key`. */
function sectionOf(request: CapturedRequest, key: string): string | undefined {
  return request.messages
    .flatMap((m) => (m.role === "system" && m.sections !== undefined ? [m.sections] : []))
    .flatMap((patch) => patch[key] ?? [])
    .at(-1);
}

/** The driver's stored `launch_plan` results, oldest first. */
async function launchResults(booted: DriverServer, threadId: string) {
  const conversation = await conversationOf(booted, threadId);
  const entries = (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
  return entries.flatMap((entry) => {
    const message = entry.model?.[0];
    return message?.role === "toolResult" && message.toolName === LAUNCH_PLAN_TOOL_NAME
      ? [message]
      : [];
  });
}

/** Whether a request belongs to a driver's completion turn: its context holds that prompt. */
function isCompletionTurn(request: CapturedRequest): boolean {
  return request.messages.some(
    (m) =>
      m.role === "user" && typeof m.content === "string" && m.content === DRIVER_COMPLETION_PROMPT,
  );
}

async function send(booted: DriverServer, threadId: string, requestId: string, text: string) {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, { requestId, text });
  expect(res.status).toBeLessThan(300);
  await idle(booted, threadId);
}

describe("launch_plan (FR-I5, AC-I2)", () => {
  it("fails without approval, launches once after it, and a repeated call creates nothing", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);

    // Proposal and launch in the same turn: no user message after the proposal.
    provider.enqueue(
      callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, PROPOSAL)),
      () => launchCall(booted),
      answer("waiting for approval"),
    );
    await send(booted, started.threadId, "m-1", "split it up");
    const refused = provider.requests.at(-1)!;
    expect(toolResultTexts(refused).at(-1)).toBe(NO_APPROVAL);
    expect(booted.launches).toEqual([]);
    expect(booted.threads.plans().all()[0]?.state).toBe("pending");

    // "go ahead": the launch. The launched discuss branch takes one answer of its own.
    provider.enqueue(() => launchCall(booted), answer("launched"), answer("branch"));
    await send(booted, started.threadId, "m-2", "go ahead");
    const plan = booted.threads.plans().all()[0]!;
    expect(plan.state).toBe("launched");
    const children = () => featureNodes(booted, started.threadId);
    for (const child of children()) await idle(booted, child.id);

    // A second launch_plan repeats the launch's requestId: it creates nothing.
    provider.enqueue(() => launchCall(booted), answer("already launched"));
    await send(booted, started.threadId, "m-3", "launch it again");
    expect(booted.launches.map(({ planId, requestId }) => ({ planId, requestId }))).toEqual([
      { planId: plan.id, requestId: `launch_plan:${plan.id}` },
      { planId: plan.id, requestId: `launch_plan:${plan.id}` },
    ]);
    expect(children().map((t) => t.doc.title)).toEqual(["API"]);
    const launched = await launchResults(booted, started.threadId);
    expect(launched.map((m) => m.isError)).toEqual([true, false, false]);
    const details = LaunchPlanResultSchema.parse(launched[1]?.details);
    expect(details.threadIds).toEqual({ [plan.branches[0]!.key]: children()[0]!.id });
    // F9: the feature root the launch created and the wave `countWave` counted, not fallbacks.
    const row = booted.threads.projection().thread(started.threadId)!.doc;
    expect(row.featureRootId).not.toBe(started.rootId);
    expect(details).toMatchObject({ featureRootId: row.featureRootId, wave: 1 });
    expect(row.waves).toBe(1);
    expect(LaunchPlanResultSchema.parse(launched[2]?.details)).toEqual(details);
  }, 30_000);

  it("refuses a reply that is not a clear yes and launches on yes (F1)", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);
    provider.enqueue(callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, PROPOSAL)), answer("approve?"));
    await send(booted, started.threadId, "m-1", "split it up");
    // A provider sends the model a tool result's text, not its details: the planId launch_plan
    // needs is in the text.
    const proposed = booted.threads.plans().all()[0]!;
    expect(toolResultTexts(provider.requests.at(-1)!).at(-1)).toContain(`planId: ${proposed.id}`);

    for (const [i, text] of ["no", "not yet, change X"].entries()) {
      provider.enqueue(() => launchCall(booted), answer("waiting"));
      await send(booted, started.threadId, `m-no-${i}`, text);
      expect(booted.launches).toEqual([]);
      expect(toolResultTexts(provider.requests.at(-1)!).at(-1)).toBe(NO_APPROVAL);
    }
    expect(booted.threads.plans().all()[0]?.state).toBe("pending");

    provider.enqueue(() => launchCall(booted), answer("launched"), answer("branch"));
    await send(booted, started.threadId, "m-yes", "yes");
    const plan = booted.threads.plans().all()[0]!;
    expect(plan.state).toBe("launched");
    for (const child of featureNodes(booted, started.threadId)) await idle(booted, child.id);

    // Multi-tree Grow FR-T1, FR-T3: a second approved plan is a second tree, and it needs its own
    // handoff doc. The first tree's HEAD-led state does not refuse it (FR-T4).
    const second = {
      threads: [{ title: "UI", brief: "Build the UI", mode: "discuss" }],
    } satisfies typeof PROPOSAL;
    provider.enqueue(callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, second)), answer("approve?"));
    await send(booted, started.threadId, "m-2", "now the UI");
    const next = booted.threads
      .plans()
      .all()
      .find((p) => p.id !== plan.id)!;
    const firstRootId = booted.threads.projection().thread(started.threadId)!.doc.featureRootId;
    provider.enqueue(
      callTools(toolCall(LAUNCH_PLAN_TOOL_NAME, { planId: next.id })),
      answer("needs a brief"),
    );
    await send(booted, started.threadId, "m-yes-2", "ok");
    expect(toolResultTexts(provider.requests.at(-1)!).at(-1)).toBe(NO_HANDOFF);

    const uiHandoff = { ...HANDOFF, title: "UI" };
    provider.enqueue(
      callTools(toolCall(LAUNCH_PLAN_TOOL_NAME, { planId: next.id, brief: uiHandoff })),
      answer("launched"),
      answer("branch"),
    );
    await send(booted, started.threadId, "m-yes-3", "yes");
    const trees = driverTreesOf(booted.threads.projection(), started.threadId);
    expect(trees.map((t) => t.doc.title)).toEqual([HANDOFF.title, "UI"]);
    for (const node of booted.threads.projection().threads()) {
      if (node.doc.rootId === trees[1]!.id && node.doc.kind !== "head") await idle(booted, node.id);
    }
    const results = (await launchResults(booted, started.threadId)).filter((m) => !m.isError);
    expect(results.map((m) => LaunchPlanResultSchema.parse(m.details))).toMatchObject([
      { featureRootId: firstRootId, wave: 1 },
      { featureRootId: trees[1]!.id, wave: 2 },
    ]);
    // FR-T2: `featureRootId` keeps naming the first tree.
    expect(booted.threads.projection().thread(started.threadId)!.doc.featureRootId).toBe(
      firstRootId,
    );

    // FR-L4: the HEAD marks a HEAD-led feature done, so the driver's propose_complete refuses.
    provider.enqueue(
      callTools(toolCall(PROPOSE_COMPLETE_TOOL_NAME, { summary: "All shipped" })),
      answer("ok"),
    );
    await send(booted, started.threadId, "m-done", "is it done?");
    expect(toolResultTexts(provider.requests.at(-1)!).at(-1)).toBe(HEAD_MARKS_DONE);
  }, 30_000);
});

describe("launch_plan handoff doc (F3, thread-structure FR-H1)", () => {
  /**
   * Propose, approve, then send `launch_plan` with `brief` (or none); the driver's last result.
   * A refused launch creates no branch, so the branch's answer is queued only for a valid doc.
   */
  async function launchWith(brief: JsonObject | undefined, { valid = true } = {}) {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);
    provider.enqueue(callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, PROPOSAL)), answer("approve?"));
    await send(booted, started.threadId, "m-1", "split it up");
    const plan = booted.threads.plans().all()[0]!;
    const call =
      brief === undefined
        ? toolCall(LAUNCH_PLAN_TOOL_NAME, { planId: plan.id })
        : toolCall(LAUNCH_PLAN_TOOL_NAME, { planId: plan.id, brief });
    provider.enqueue(callTools(call), answer(valid ? "launched" : "refused"));
    if (valid) provider.enqueue(answer("branch"));
    await send(booted, started.threadId, "m-yes", "yes");
    for (const child of featureNodes(booted, started.threadId)) await idle(booted, child.id);
    const launched = (await launchResults(booted, started.threadId)).at(-1);
    return { booted, plan, launched };
  }

  it("makes the rendered doc the HEAD's first entry and keeps goal and bar on the root", async () => {
    const { booted, plan, launched } = await launchWith(HANDOFF);
    expect(launched?.isError).toBe(false);
    const rootId = LaunchPlanResultSchema.parse(launched?.details).featureRootId;
    const root = booted.threads.projection().thread(rootId)!.doc;
    expect(root).toMatchObject({
      title: HANDOFF.title,
      lead: "head",
      handoff: { goal: HANDOFF.goal, acceptanceBar: HANDOFF.acceptanceBar },
    });
    const conversation = await conversationOf(booted, rootId);
    const entries = (await conversation.entries({ order: "ascending" }, 1, undefined, ctx)).items;
    expect(entries[0]?.kind).toBe(FEATURE_BRIEF_ENTRY);
    expect(entries[0]?.model?.[0]).toMatchObject({
      role: "user",
      content: renderHandoff({ handoff: HANDOFF, branches: plan.branches }),
    });
  }, 30_000);

  it("names the HEAD in the driver's section on its next turn", async () => {
    const { booted, launched } = await launchWith(HANDOFF);
    const rootId = LaunchPlanResultSchema.parse(launched?.details).featureRootId;
    const driverId = booted.threads.plans().all()[0]!.threadId;
    provider.enqueue(answer("ok"));
    await send(booted, driverId, "m-after", "how is it going?");
    const section = sectionOf(provider.requests.at(-1)!, DRIVER_SECTION_KEY);
    expect(section).toContain(`Its HEAD (thread:${rootId}) leads it now`);
  }, 30_000);

  it("refuses a first launch without the handoff doc", async () => {
    const { booted, launched } = await launchWith(undefined, { valid: false });
    expect(launched?.isError).toBe(true);
    expect(booted.launches).toEqual([]);
    expect(booted.threads.plans().all()[0]?.state).toBe("pending");
  }, 30_000);

  it("names a missing part of the handoff doc", async () => {
    const { escalation: _, ...partial } = HANDOFF;
    const { booted, launched } = await launchWith(partial, { valid: false });
    expect(launched?.isError).toBe(true);
    expect(booted.launches).toEqual([]);
  }, 30_000);
});

describe("propose_complete and POST /threads/:id/feature-complete (FR-I11)", () => {
  it("confirms the card with a summary turn and the driver goes Done", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);
    const confirm = (requestId: string) =>
      callApi(booted, "POST", `/threads/${started.threadId}/feature-complete`, { requestId });

    // No card yet.
    const early = await confirm("c-0");
    expect(early.status).toBe(409);

    provider.enqueue(
      callTools(toolCall(PROPOSE_COMPLETE_TOOL_NAME, { summary: "Dark mode shipped" })),
      answer("confirm when ready"),
    );
    await send(booted, started.threadId, "m-1", "all done?");

    // One step: write_summary ends the completion turn, and the standalone driver settles no group.
    provider.enqueue(
      callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Shipped: dark mode. Open: none." })),
    );
    const before = provider.requests.length;
    const res = await confirm("c-1");
    expect(res.status).toBe(200);
    await idle(booted, started.threadId);
    // F2: the driver's completion turn is sent the driver's own completion prompt.
    const completion = provider.requests.slice(before).filter(isCompletionTurn);
    expect(completion.length).toBeGreaterThan(0);
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(started.threadId)?.doc).toMatchObject({
        lifecycle: "completed",
        summary: "Shipped: dark mode. Open: none.",
      }),
    );
    // A retried confirm after Done is a no-op.
    expect((await confirm("c-1")).status).toBe(200);

    // F2: a plain thread's completion turn gets the plain prompt and no driver section. The
    // driver is standalone, so the root runs no fork-settled turn first.
    await idle(booted, started.rootId);
    const plain = provider.requests.length;
    // One step: the root's completion turn takes no answer after write_summary here.
    provider.enqueue(callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Root done." })));
    const rootDone = await callApi(booted, "POST", `/threads/${started.rootId}/complete`, {
      requestId: "c-root",
    });
    expect(rootDone.status).toBeLessThan(300);
    await idle(booted, started.rootId);
    const rootRequests = provider.requests
      .slice(plain)
      .filter((request) =>
        request.messages.some((m) => m.role === "user" && m.content === COMPLETION_PROMPT),
      );
    expect(rootRequests.length).toBeGreaterThan(0);
    expect(provider.requests.slice(plain).filter(isCompletionTurn)).toEqual([]);
    for (const request of rootRequests) {
      expect(sectionOf(request, DRIVER_SECTION_KEY)).toBeUndefined();
    }
  }, 30_000);

  it("completes in process with no Request: not_found, the summary turn, then conflict", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);
    const complete = completeInProcess(booted.threads);

    expect(await complete({ threadId: "nope", requestId: "c-0" })).toMatchObject({
      kind: "not_found",
    });

    provider.enqueue(
      callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Shipped in process." })),
    );
    expect(await complete({ threadId: started.threadId, requestId: "c-1" })).toEqual({
      kind: "changed",
    });
    await idle(booted, started.threadId);
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(started.threadId)?.doc).toMatchObject({
        lifecycle: "completed",
        summary: "Shipped in process.",
      }),
    );

    expect(await complete({ threadId: started.threadId, requestId: "c-2" })).toEqual({
      kind: "conflict",
      message: "A completed branch cannot be completed",
    });
  }, 30_000);

  it("refuses a thread that is not a driver", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);
    const res = await callApi(booted, "POST", `/threads/${started.rootId}/feature-complete`, {
      requestId: "c-1",
    });
    expect(res.status).toBe(409);
  }, 30_000);
});

describe("DELETE /threads/:id of a driver (FR-I13)", () => {
  it("404s for every thread: no thread delete route exists behind the driver guard (F8)", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const driver = await startDriver(booted, dir);
    await idle(booted, driver.threadId);
    // An idle driver passes the guard; a non-driver thread never reaches it. Both 404 alike.
    for (const id of [driver.threadId, driver.rootId]) {
      const res = await callApi(booted, "DELETE", `/threads/${id}`, {
        requestId: `d-${id}`,
        confirm: booted.threads.projection().thread(id)!.doc.title,
      });
      expect(res.status).toBe(404);
      expect(booted.threads.projection().thread(id)?.doc.deletedAt).toBeUndefined();
    }
  }, 30_000);

  it("is refused with 409 project_busy while its feature root has a running node", async () => {
    provider.enqueue(answer("noted"));
    const booted = await boot();
    const driver = await startDriver(booted, dir);
    await idle(booted, driver.threadId);

    // The Improve root stands in for the feature root; a second driver under it is running.
    const projection = booted.threads.projection();
    const row = projection.thread(driver.threadId)!;
    await booted.server.harness.commit(async (tx) => {
      const doc = await tx.doc(ThreadDocs, row.id, row.doc);
      doc.featureRootId = driver.rootId;
    }, ctx);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await held;
      return answer("noted");
    });
    const other = await callApi(booted, "POST", `/projects/${driver.projectId}/improve`, {
      requestId: "s-2",
      text: "Fix login",
    });
    const otherId = StartResponseSchema.parse(other.json).threadId;
    await vi.waitFor(() => expect(projection.runtime(otherId).run).toBe("active"));

    const res = await callApi(booted, "DELETE", `/threads/${driver.threadId}`, {
      requestId: "d-1",
      confirm: "Add dark mode",
    });
    expect(res.status).toBe(409);
    const error = ApiErrorSchema.parse(res.json).error;
    expect(error.code).toBe("project_busy");
    expect(error.liveThreads?.map((t) => t.id)).toContain(otherId);
    expect(projection.thread(driver.threadId)?.doc.deletedAt).toBeUndefined();
    release();
    await idle(booted, otherId);
  }, 30_000);
});
