/**
 * Per-thread extension instances (FR-E7, FR-E8) through the dispatcher on a real pi-durable harness
 * with the scripted provider.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { type Conversation, createRegistry, type Harness } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  createExtensionInstances,
  NO_SCRATCH,
  type ExtensionInstances,
  type ExtensionRef,
  type ThreadExtensions,
} from "./instances";

const ctx = BACKGROUND_CONTEXT;
const SUPPORTED: ExtensionRef = {
  id: "supported",
  path: join(import.meta.dirname, "..", "testing", "fixtures", "supported.js"),
};
const LIFECYCLE: ExtensionRef = {
  id: "lifecycle",
  path: join(import.meta.dirname, "fixtures", "lifecycle.js"),
};

const SHADOW: ExtensionRef = {
  id: "shadow",
  path: join(import.meta.dirname, "..", "testing", "fixtures", "shadow.js"),
};

const SLOW_SHUTDOWN: ExtensionRef = {
  id: "slow-shutdown",
  path: join(import.meta.dirname, "fixtures", "slow-shutdown.js"),
};

/** What `fixtures/lifecycle.js` recorded on `globalThis.__lifecycleEvents`. */
const events = (): string[] =>
  z.array(z.string()).parse(Reflect.get(globalThis, "__lifecycleEvents") ?? []);

let dir: string;
const open: Harness[] = [];
const created: ExtensionInstances[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-instances-"));
  Reflect.set(globalThis, "__lifecycleEvents", []);
  Reflect.set(globalThis, "__shutdownGate", undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const instances of created.splice(0)) await instances.dispose();
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

type Setup = {
  readonly instances: ExtensionInstances;
  readonly provider: ScriptedProvider;
  readonly harness: Harness;
  /** Every line, as `level: text`. */
  readonly logs: string[];
};

async function setup(
  enabledFor: (threadId: string) => readonly ExtensionRef[],
  idleMs?: number,
  more: {
    readonly catalog?: readonly ExtensionRef[];
    readonly reservedToolNames?: ReadonlySet<string>;
    /** The thread's working directory; default `dir`. Undefined: no scratch worktree. */
    readonly cwd?: (threadId: string) => string | undefined;
    readonly hideTools?: Parameters<typeof createExtensionInstances>[0]["hideTools"];
  } = {},
): Promise<Setup> {
  const logs: string[] = [];
  const instances = await createExtensionInstances({
    catalog: more.catalog ?? [SUPPORTED, LIFECYCLE],
    ...(more.reservedToolNames === undefined ? {} : { reservedToolNames: more.reservedToolNames }),
    enabledFor: (threadId): ThreadExtensions => ({
      cwd: more.cwd === undefined ? dir : more.cwd(threadId),
      extensions: enabledFor(threadId),
    }),
    log: {
      info: (line) => logs.push(`info: ${line}`),
      warn: (line) => logs.push(`warn: ${line}`),
      debug: (line) => logs.push(`debug: ${line}`),
    },
    postSystemEntry: () => undefined,
    ...(more.hideTools === undefined ? {} : { hideTools: more.hideTools }),
    ...(idleMs === undefined ? {} : { idleMs }),
  });
  created.push(instances);
  const provider = createScriptedProvider();
  const registry = createRegistry();
  registry.install(instances.extension);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry },
    context: ctx,
  });
  open.push(harness);
  harness.resume();
  return { instances, provider, harness, logs };
}

async function thread(s: Setup): Promise<Conversation> {
  return s.harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model: s.provider.model } },
    ctx,
  );
}

/** Runs one input whose model calls `tools` in order, then answers. */
async function run(s: Setup, conversation: Conversation, tools: readonly string[]): Promise<void> {
  s.provider.enqueue(
    ...tools.map((name, i) => callTools(toolCall(name, { text: `${i}` }, `c${i}`))),
    answer("done"),
  );
  const submission = await conversation.submit({ type: "input", content: "go" }, ctx);
  const settled = await submission.wait(ctx);
  if (settled.status !== "done") throw new Error(`run did not finish: ${JSON.stringify(settled)}`);
}

/** The text of each tool result, oldest first. */
async function results(conversation: Conversation): Promise<string[]> {
  const page = await conversation.entries({ order: "ascending" }, 200, undefined, ctx);
  return page.items.flatMap((entry) => {
    const message = entry.model?.[0];
    return message?.role === "toolResult" ? [text(message)] : [];
  });
}

function text(message: ToolResultMessage): string {
  return message.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
}

describe("createExtensionInstances", () => {
  it("gives each thread its own instance, so fixture_count counts per thread", async () => {
    const s = await setup(() => [SUPPORTED]);
    const a = await thread(s);
    const b = await thread(s);

    await run(s, a, ["fixture_count", "fixture_count"]);
    await run(s, b, ["fixture_count"]);
    await run(s, a, ["fixture_count"]);

    expect(await results(a)).toEqual(["count=1 text=0", "count=2 text=1", "count=3 text=0"]);
    expect(await results(b)).toEqual(["count=1 text=0"]);
  });

  it("loads the module again per instance, so module-level state is per thread", async () => {
    const s = await setup(() => [LIFECYCLE]);
    const a = await thread(s);
    const b = await thread(s);

    await run(s, a, ["lifecycle_count", "lifecycle_count"]);
    await run(s, b, ["lifecycle_count"]);

    expect(await results(a)).toEqual(["module count=1", "module count=2"]);
    expect(await results(b)).toEqual(["module count=1"]);
    expect(events()).toEqual(["start count=0", "start count=0"]);
  });

  it("routes hooks to the thread's instance: the tool_call guard blocks", async () => {
    const s = await setup(() => [SUPPORTED]);
    const a = await thread(s);
    s.provider.enqueue(
      callTools(toolCall("fixture_count", { text: "forbidden" }, "c1")),
      answer("ok"),
    );
    const settled = await (await a.submit({ type: "input", content: "go" }, ctx)).wait(ctx);

    expect(settled.status).toBe("done");
    expect(await results(a)).toEqual([
      "<harness>\n[error] Tool call blocked: fixture says no\n</harness>",
    ]);
  });

  it("refuses a catalog tool the thread has not enabled", async () => {
    const s = await setup((threadId) => (threadId === "1" ? [SUPPORTED] : [LIFECYCLE]));
    const a = await s.harness.root(ctx, { agent: { model: s.provider.model } });
    const b = await thread(s);
    expect(String(a.id)).toBe("1");

    await run(s, a, ["fixture_count"]);
    await run(s, b, ["fixture_count", "lifecycle_count"]);

    expect(await results(a)).toEqual(["count=1 text=0"]);
    expect(await results(b)).toEqual([
      "Tool fixture_count is not available: no extension enabled in this thread provides it.",
      "module count=1",
    ]);
  });

  it("never offers a tool the thread did not enable, from the first request on, so the tool list never changes mid-run", async () => {
    const s = await setup(() => [SUPPORTED]);
    const a = await s.harness.root(ctx, { agent: { model: s.provider.model } });

    await run(s, a, ["fixture_count"]);

    expect(s.provider.requests.length).toBeGreaterThanOrEqual(2);
    for (const request of s.provider.requests) {
      expect(request.toolNames).toContain("fixture_count");
      expect(request.toolNames).not.toContain("lifecycle_count");
    }
  });

  it("reports the catalog tools a thread did not enable, once per new instance (FR-T5)", async () => {
    const reports: { thread: string; all: string[]; hidden: readonly string[] }[] = [];
    const s = await setup((threadId) => (threadId === "1" ? [SUPPORTED] : [LIFECYCLE]), undefined, {
      hideTools: (id, tools) =>
        reports.push({ thread: String(id), all: [...tools.dispatcherTools], hidden: tools.hidden }),
    });
    const a = await s.harness.root(ctx, { agent: { model: s.provider.model } });

    await run(s, a, ["fixture_count"]);
    await run(s, a, []);

    expect(reports).toHaveLength(1);
    expect(reports[0]?.all).toEqual(expect.arrayContaining(["fixture_count", "lifecycle_count"]));
    expect(reports[0]?.hidden).toContain("lifecycle_count");
    expect(reports[0]?.hidden).not.toContain("fixture_count");
  });

  it("refuses every tool when the thread has no scratch worktree, never the live folder (FR-S4)", async () => {
    const s = await setup(() => [SUPPORTED], undefined, { cwd: () => undefined });
    const a = await s.harness.root(ctx, { agent: { model: s.provider.model } });
    await run(s, a, ["fixture_count"]);
    expect(await results(a)).toEqual([NO_SCRATCH]);
  });

  it("disposes an instance after 10 minutes with no run and creates it again on the next run", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const s = await setup(() => [SUPPORTED, LIFECYCLE]);
    const a = await thread(s);

    await run(s, a, ["fixture_count", "lifecycle_count"]);
    s.instances.runEnded(String(a.id));
    await vi.advanceTimersByTimeAsync(599_000);
    expect(events()).toEqual(["start count=0"]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(events()).toEqual(["start count=0", "shutdown count=1"]);

    await run(s, a, ["fixture_count", "lifecycle_count"]);
    expect(events()).toEqual(["start count=0", "shutdown count=1", "start count=0"]);
    expect(await results(a)).toEqual([
      "count=1 text=0",
      "module count=1",
      "count=1 text=0",
      "module count=1",
    ]);
  });

  it("waits for an idle instance's shutdown before starting the next one (F24)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    Reflect.set(globalThis, "__shutdownGate", gate);
    const s = await setup(() => [SLOW_SHUTDOWN]);
    const a = await thread(s);

    await s.instances.forThread(a.id);
    s.instances.runEnded(String(a.id));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(events()).toEqual(["start", "shutdown begin"]);

    const next = s.instances.forThread(a.id);
    // Real time (only setTimeout is faked) for the new instance's module load to finish.
    const until = Date.now() + 300;
    while (Date.now() < until) await new Promise((resolve) => setImmediate(resolve));
    expect(events()).toEqual(["start", "shutdown begin"]);

    release();
    expect(await next).toBeDefined();
    expect(events()).toEqual(["start", "shutdown begin", "shutdown end", "start"]);
  });

  it("keeps the instance while a run is going, and a new run cancels the idle timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    const s = await setup(() => [LIFECYCLE]);
    const a = await thread(s);

    await run(s, a, ["lifecycle_count"]);
    await vi.advanceTimersByTimeAsync(500_000);
    await run(s, a, ["lifecycle_count"]);
    await vi.advanceTimersByTimeAsync(500_000);

    expect(events()).toEqual(["start count=0"]);
    expect(await results(a)).toEqual(["module count=1", "module count=2"]);
  });

  it("forThread creates the instance once, reuses it, and dispose() shuts every instance down", async () => {
    const s = await setup(() => [LIFECYCLE]);
    const a = await thread(s);
    const b = await thread(s);

    const first = await s.instances.forThread(a.id);
    expect(await s.instances.forThread(a.id)).toBe(first);
    await s.instances.forThread(b.id);
    expect(events()).toEqual(["start count=0", "start count=0"]);

    await s.instances.dispose();
    expect(events()).toEqual([
      "start count=0",
      "start count=0",
      "shutdown count=0",
      "shutdown count=0",
    ]);
    expect(await s.instances.forThread(a.id)).toBeUndefined();
  });

  it("never registers a tool canopy provides: read stays, web_search is dispatched, the drop is logged", async () => {
    const s = await setup(() => [SHADOW], undefined, {
      catalog: [SHADOW],
      reservedToolNames: new Set(["read"]),
    });
    const a = await thread(s);

    await run(s, a, ["web_search"]);

    expect(await results(a)).toEqual(["extension web_search"]);
    expect((s.instances.extension.tools ?? []).map((tool) => tool.name)).toEqual(["web_search"]);
    expect(s.logs.filter((line) => line.includes("canopy provides"))).toEqual([
      "info: extension shadow: tool read not loaded: canopy provides read",
    ]);
  });

  it("logs one info line per loaded extension and no skipped line above debug", async () => {
    const s = await setup(() => [SHADOW], undefined, { catalog: [SHADOW] });

    expect(s.logs.filter((line) => line.includes("loaded"))).toEqual([
      "info: extension shadow: loaded, 2 tools, 2 CLI-only calls skipped (on(session_tree), registerCommand(deploy))",
    ]);
    const skipped = s.logs.filter((line) => line.includes("skipped"));
    expect(
      skipped.filter((line) => !line.startsWith("debug: ") && !line.includes("loaded")),
    ).toEqual([]);
  });

  it("re-reads the enabled set on the next run and rebuilds the instance when it changed", async () => {
    let enabled: readonly ExtensionRef[] = [LIFECYCLE];
    const s = await setup(() => enabled);
    const a = await thread(s);

    await run(s, a, ["lifecycle_count"]);
    enabled = [LIFECYCLE, SUPPORTED];
    await run(s, a, ["lifecycle_count", "fixture_count"]);

    expect(events()).toEqual(["start count=0", "shutdown count=1", "start count=0"]);
    expect(await results(a)).toEqual(["module count=1", "module count=1", "count=1 text=1"]);
  });
});
