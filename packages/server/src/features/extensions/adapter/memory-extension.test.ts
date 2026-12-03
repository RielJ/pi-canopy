/**
 * The user's real memory extension (`~/.pi/agent/extensions/memory`) adapted onto a harness, the
 * way a thread loads it. Skipped where it is not installed. The store goes to a temporary
 * `PI_MEMORY_DIR`, never `~/.pi/memory`.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry,
  defineExtension,
  defineTool,
  type Harness,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { loadExtensionAt } from "../recorder/record";
import { adaptExtension } from "./adapt";

const ctx = BACKGROUND_CONTEXT;
const MEMORY = join(homedir(), ".pi", "agent", "extensions", "memory");

/** A host tool named like a web reader, so a call to it taints the session for memory. */
const webRead = defineTool({
  name: "web_read",
  description: "Read a URL.",
  parameters: { type: "object", properties: {} },
  execute: async () => ({ output: [{ type: "text", text: "page text" }] }),
});

let dir: string;
let harness: Harness | undefined;
let memoryDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-memory-"));
  memoryDir = process.env.PI_MEMORY_DIR;
  process.env.PI_MEMORY_DIR = join(dir, "memory");
});

afterEach(async () => {
  await harness?.close(ctx);
  harness = undefined;
  if (memoryDir === undefined) delete process.env.PI_MEMORY_DIR;
  else process.env.PI_MEMORY_DIR = memoryDir;
  await rm(dir, { recursive: true, force: true });
});

describe.skipIf(!existsSync(MEMORY))("the real memory extension on a harness", () => {
  it("adds the core block, and saves a remember-this note directly after outside reads", async () => {
    await mkdir(join(dir, "memory", "global"), { recursive: true });
    await writeFile(
      join(dir, "memory", "global", "core.md"),
      "---\nscope: global\n---\n- Indent with tabs — why: house style\n",
    );
    const loaded = await loadExtensionAt(MEMORY);
    if (loaded.error !== undefined) throw new Error(loaded.error);
    const [extension] = loaded.extensions;
    if (extension === undefined) throw new Error("memory did not load");
    const adapted = adaptExtension({
      extension,
      extensionId: "memory",
      cwd: dir,
      sessionId: "thread-test",
      log: () => {},
      postSystemEntry: () => {},
    });
    await adapted.onSessionStart();

    const provider = createScriptedProvider();
    const registry = createRegistry();
    registry.install(defineExtension({ name: "host", tools: [webRead] }));
    registry.install(adapted.extension);
    ({ harness } = await openSqliteHarness({
      path: join(dir, "harness.sqlite"),
      options: { models: provider.models, registry },
      context: ctx,
    }));
    harness.resume();
    const root = await harness.root(ctx, { agent: { model: provider.model } });
    const run = async (content: string) => {
      const settled = await (await root.submit({ type: "input", content }, ctx)).wait(ctx);
      if (settled.status !== "done") throw new Error(`run did not finish: ${settled.status}`);
    };

    provider.enqueue(callTools(toolCall("web_read", {}, "w-1")), answer("read"));
    await run("look it up");
    expect(JSON.stringify(provider.requests[0]?.messages)).toContain(
      "- Indent with tabs — why: house style",
    );

    const next = provider.requests.length;
    provider.enqueue(
      callTools(
        toolCall(
          "memory_write",
          {
            summary: "Use pnpm, not npm",
            why: "the repo has a pnpm lockfile",
            requested_by: "user",
          },
          "m-1",
        ),
      ),
      answer("saved"),
    );
    await run("remember this: use pnpm, not npm");
    // The session read outside content, so only a save the user asked for in this run's prompt
    // skips the inbox.
    expect(toolResultTexts(provider.requests[next + 1]!).at(-1)).toMatch(/^Saved \[\[/);
    await adapted.onSessionShutdown();
  });
});
