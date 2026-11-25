import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  createRegistry,
  defineExtension,
  defineTool,
  type Harness,
  hook,
  type ToolRegistration,
  ToolTask,
} from "@earendil-works/pi-durable";
import { RESTART_EXIT_CODE } from "@pi-canopy/shared/installs/install";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  createRestartTrigger,
  DEFAULT_RESTART_WAIT_MS,
  type RestartTrigger,
  restartWaitMs,
} from "./restart-trigger";

const ctx = BACKGROUND_CONTEXT;

function recorder(options: Parameters<typeof createRestartTrigger>[0] = {}) {
  const events: string[] = [];
  const trigger = createRestartTrigger({
    exit: (code) => events.push(`exit ${code}`),
    ...options,
  });
  return { events, trigger };
}

describe("createRestartTrigger with no tool calls running", () => {
  it("runs the attached shutdown once and exits 75 after close", () => {
    const { events, trigger } = recorder();
    trigger.attach(() => events.push("shutdown"));
    expect(trigger.request()).toBe(true);
    expect(trigger.request()).toBe(false);
    trigger.shuttingDown();
    expect(events).toEqual(["shutdown"]);
    trigger.afterClose();
    expect(events).toEqual(["shutdown", `exit ${RESTART_EXIT_CODE}`]);
    expect(trigger.requested()).toBe(true);
  });

  it("runs the shutdown on attach when a restart was requested before it", () => {
    const { events, trigger } = recorder();
    expect(trigger.request()).toBe(true);
    expect(events).toEqual([]);
    trigger.attach(() => events.push("shutdown"));
    expect(events).toEqual(["shutdown"]);
  });

  it("does not restart once a signal shutdown started", () => {
    const { events, trigger } = recorder();
    trigger.attach(() => events.push("shutdown"));
    trigger.shuttingDown();
    expect(trigger.request()).toBe(false);
    trigger.afterClose();
    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
  });
});

describe("restartWaitMs", () => {
  it("reads PI_CANOPY_RESTART_WAIT_MS and falls back to 10 minutes", () => {
    expect(restartWaitMs({ PI_CANOPY_RESTART_WAIT_MS: "2500" })).toBe(2500);
    expect(restartWaitMs({ PI_CANOPY_RESTART_WAIT_MS: "0" })).toBe(0);
    expect(restartWaitMs({})).toBe(DEFAULT_RESTART_WAIT_MS);
    expect(restartWaitMs({ PI_CANOPY_RESTART_WAIT_MS: "soon" })).toBe(DEFAULT_RESTART_WAIT_MS);
    expect(restartWaitMs({ PI_CANOPY_RESTART_WAIT_MS: "-5" })).toBe(DEFAULT_RESTART_WAIT_MS);
    expect(DEFAULT_RESTART_WAIT_MS).toBe(600_000);
  });
});

// The drain, on a real harness: the trigger's hooks installed the way the restart feature does.

type Latch = { promise: Promise<void>; open: () => void };

function latch(): Latch {
  let open = (): void => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const NO_ARGS = { type: "object", properties: {}, additionalProperties: false } as const;

/** `slow`: signals when it starts, then waits for the test. `quick`: counts its runs. */
function tools(): {
  slow: ToolRegistration;
  quick: ToolRegistration;
  started: Latch;
  release: Latch;
  quickRuns: () => number;
} {
  const started = latch();
  const release = latch();
  let quickRuns = 0;
  return {
    slow: defineTool({
      name: "slow",
      description: "Wait, then answer.",
      parameters: NO_ARGS,
      execute: async () => {
        started.open();
        await release.promise;
        return { output: [{ type: "text", text: "slow done" }] };
      },
    }),
    quick: defineTool({
      name: "quick",
      description: "Answer at once.",
      parameters: NO_ARGS,
      execute: async () => {
        quickRuns++;
        return { output: [{ type: "text", text: "quick done" }] };
      },
    }),
    started,
    release,
    quickRuns: () => quickRuns,
  };
}

let dir: string;
const open: Harness[] = [];
let releaseAll: (() => void)[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-restart-"));
});

afterEach(async () => {
  for (const release of releaseAll.splice(0)) release();
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
  releaseAll = [];
});

async function openHarness(input: {
  provider: ScriptedProvider;
  trigger: RestartTrigger;
  toolset: ReturnType<typeof tools>;
}): Promise<Harness> {
  const registry = createRegistry();
  registry.install(
    defineExtension({ name: "tools", tools: [input.toolset.slow, input.toolset.quick] }),
  );
  registry.install(
    defineExtension({ name: "canopy-restart", hooks: [hook(ToolTask, input.trigger.toolHooks)] }),
  );
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: input.provider.models, registry },
    context: ctx,
  });
  open.push(harness);
  harness.resume();
  return harness;
}

async function startInput(conversation: Conversation, content: string): Promise<void> {
  await conversation.submit({ type: "input", content }, ctx);
}

function silentLog() {
  return {
    info: vi.fn<(...args: unknown[]) => void>(),
    warn: vi.fn<(...args: unknown[]) => void>(),
  };
}

describe("createRestartTrigger while a tool call runs", () => {
  it("waits for the call to finish, then shuts down", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(callTools(toolCall("slow", {}, "call-1")), answer("done"));
    const toolset = tools();
    releaseAll.push(toolset.release.open);
    const log = silentLog();
    const { events, trigger } = recorder({ log });
    trigger.attach(() => events.push("shutdown"));
    const harness = await openHarness({ provider, trigger, toolset });
    const root = await harness.root(ctx, { agent: { model: provider.model } });

    await startInput(root, "run slow");
    await toolset.started.promise;
    expect(trigger.running()).toMatchObject([{ name: "slow", callId: "call-1" }]);

    expect(trigger.request()).toBe(true);
    expect(trigger.request()).toBe(false);
    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ tools: [expect.objectContaining({ name: "slow" })] }),
      "restart pending: 1 tool calls running",
    );

    toolset.release.open();
    await vi.waitFor(() => expect(events).toEqual(["shutdown"]));
    expect(trigger.running()).toEqual([]);
    expect(trigger.requested()).toBe(true);
    trigger.shuttingDown();
    trigger.afterClose();
    expect(events).toEqual(["shutdown", `exit ${RESTART_EXIT_CODE}`]);
  });

  it("parks a new call while draining, and the next server runs it", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(
      callTools(toolCall("slow", {}, "call-slow")),
      callTools(toolCall("quick", {}, "call-quick")),
    );
    const toolset = tools();
    releaseAll.push(toolset.release.open);
    const { events, trigger } = recorder({ log: silentLog() });
    trigger.attach(() => events.push("shutdown"));
    const harness = await openHarness({ provider, trigger, toolset });
    const first = await harness.root(ctx, { agent: { model: provider.model } });
    const second = await harness.createConversation(
      { ownership: { kind: "ownerless" }, agent: { model: provider.model } },
      ctx,
    );

    await startInput(first, "run slow");
    await toolset.started.promise;
    expect(trigger.request()).toBe(true);
    await startInput(second, "run quick");
    // The quick call reached its gate: the provider answered with it, and it did not run.
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(toolset.quickRuns()).toBe(0);
    expect(trigger.running().map((tool) => tool.name)).toEqual(["slow"]);

    toolset.release.open();
    await vi.waitFor(() => expect(events).toEqual(["shutdown"]));
    expect(toolset.quickRuns()).toBe(0);

    // The restart: close, open the same file with a fresh trigger. Durable wakes the parked call.
    await harness.close(ctx);
    open.splice(open.indexOf(harness), 1);
    provider.enqueue(answer("slow answered"), answer("quick answered"));
    const next = recorder({ log: silentLog() });
    await openHarness({ provider, trigger: next.trigger, toolset });
    await vi.waitFor(() => expect(toolset.quickRuns()).toBe(1), { timeout: 5000 });
  });

  it("cuts the calls still running once the wait is over", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(callTools(toolCall("slow", {}, "call-1")), answer("done"));
    const toolset = tools();
    releaseAll.push(toolset.release.open);
    const log = silentLog();
    const { events, trigger } = recorder({ log, waitMs: 50 });
    trigger.attach(() => events.push("shutdown"));
    const harness = await openHarness({ provider, trigger, toolset });
    const root = await harness.root(ctx, { agent: { model: provider.model } });

    await startInput(root, "run slow");
    await toolset.started.promise;
    trigger.request();
    await vi.waitFor(() => expect(events).toEqual(["shutdown"]));
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        waitMs: 50,
        tools: [expect.objectContaining({ name: "slow", callId: "call-1" })],
      }),
      "restart wait over: cutting 1 tool calls",
    );
    expect(trigger.requested()).toBe(true);
  });

  it("stops waiting when a signal shutdown starts during the drain", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(callTools(toolCall("slow", {}, "call-1")), answer("done"));
    const toolset = tools();
    releaseAll.push(toolset.release.open);
    const { events, trigger } = recorder({ log: silentLog() });
    trigger.attach(() => events.push("shutdown"));
    const harness = await openHarness({ provider, trigger, toolset });
    const root = await harness.root(ctx, { agent: { model: provider.model } });

    await startInput(root, "run slow");
    await toolset.started.promise;
    trigger.request();
    trigger.shuttingDown();
    toolset.release.open();
    await vi.waitFor(() => expect(trigger.running()).toEqual([]));
    trigger.afterClose();
    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
  });
});
