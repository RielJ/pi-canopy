/**
 * Harness-level: a real pi-durable 1.6.0 Harness on node SQLite with a scripted provider. A `run`
 * tool's output is filtered by the afterTool hook, then the model calls `recall` and gets the raw
 * text back from the blob store.
 */
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  createRegistry,
  defineExtension,
  defineTool,
  type Harness,
} from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { createContextEconomy } from "./context-economy";
import { readFilterRecord } from "./details";
import { ENV_SECRET, envOutput, GIT_LOG_FAILURE_LINE, gitLogOutput } from "./fixtures";
import { cavemanText, EXPLAINER_TEXT } from "./sections";
import { argsId } from "./vendor/condensed-milk/args-mask";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-ce-harness-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

/** Stand-in for the M1 `run({ argv })` tool: returns a fixed output per program. */
const runTool = defineTool({
  name: "run",
  description: "Run a program.",
  parameters: {
    type: "object",
    properties: { argv: { type: "array", items: { type: "string" }, minItems: 1 } },
    required: ["argv"],
    additionalProperties: false,
  },
  execute: async (args) => {
    const program = z.object({ argv: z.array(z.string()) }).parse(args).argv[0];
    const text = program === "env" ? envOutput() : gitLogOutput();
    return { output: [{ type: "text", text }], details: { exitCode: 0 } };
  },
});

/** Stand-in for a `write` tool: writes `content` to `path` under the test directory. */
const writeTool = defineTool({
  name: "write",
  description: "Write a file.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
    additionalProperties: false,
  },
  execute: async (args) => {
    const { path, content } = z.object({ path: z.string(), content: z.string() }).parse(args);
    await writeFile(join(dir, path), content);
    return { output: [{ type: "text", text: `wrote ${path}` }] };
  },
});

async function openConversation(provider: ScriptedProvider): Promise<Conversation> {
  const economy = createContextEconomy({ dataDir: dir, mode: "lite" });
  const registry = createRegistry();
  const runExtension = defineExtension({ name: "test-run", tools: [runTool, writeTool] });
  registry.install(runExtension);
  registry.install(economy.extension);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry },
    context: ctx,
  });
  open.push(harness);
  return harness.root(ctx, {
    agent: { model: provider.model, extensions: [runExtension, economy.extension] },
  });
}

async function ask(conversation: Conversation, content: string): Promise<void> {
  const settled = await (await conversation.submit({ type: "input", content }, ctx)).wait(ctx);
  if (settled.status !== "done") throw new Error(`input not answered: ${JSON.stringify(settled)}`);
}

/** Every section patch in a request's system messages, in order (Durable writes `pi.system` entries, dist/harness/prompt.js:56-75). */
function sectionPatches(messages: readonly Message[]): Record<string, string | null>[] {
  return messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined ? [m.sections] : [],
  );
}

async function blobNames(): Promise<string[]> {
  try {
    return await readdir(join(dir, "blobs"));
  } catch {
    return [];
  }
}

describe("context economy in a Harness", () => {
  it("filters a run result via afterTool, then recall returns the raw text", async () => {
    const provider = createScriptedProvider();
    let sha = "";
    provider.enqueue(
      callTools(toolCall("run", { argv: ["git", "log"] }, "call-1")),
      (request) => {
        const shown = toolResultTexts(request).at(-1) ?? "";
        sha = /\[raw: ([0-9a-f]{64})\]$/.exec(shown)?.[1] ?? "";
        return callTools(toolCall("recall", { id: sha, grep: "fatal" }, "call-2"));
      },
      callTools(toolCall("recall", { match: "git log" }, "call-3")),
      (request) => {
        const id = /#([0-9a-f]{10})/.exec(toolResultTexts(request).at(-1) ?? "")?.[1] ?? "";
        return callTools(toolCall("recall", { id: `#${id}`, raw: true, limit: 4 }, "call-4"));
      },
      answer("done"),
    );
    const conversation = await openConversation(provider);
    await ask(conversation, "show the log");

    // 1. The model saw the filtered output, with the failure line kept and the raw marker.
    const filtered = toolResultTexts(provider.requests[1]!).at(-1) ?? "";
    expect(filtered.length).toBeLessThan(gitLogOutput().length / 3);
    expect(filtered).not.toContain("Author:");
    expect(filtered).toContain(GIT_LOG_FAILURE_LINE);
    expect(await blobNames()).toEqual([sha]);

    // 2. The stored result carries the filter record beside the tool's details.
    const page = await conversation.entries({ order: "ascending" }, 100, undefined, ctx);
    const stored = page.items.flatMap((e) => e.model ?? []).find((m) => m.role === "toolResult");
    expect(stored?.role === "toolResult" ? stored.details : undefined).toMatchObject({
      exitCode: 0,
    });
    expect(
      readFilterRecord(stored?.role === "toolResult" ? stored.details : undefined),
    ).toMatchObject({
      filter: "git log",
      rawSha: sha,
    });

    // 3. recall by sha returns raw lines from before the filter (the commit body is in the raw only).
    const recalled = toolResultTexts(provider.requests[2]!).at(-1) ?? "";
    expect(recalled).toMatch(/^\[cm-recall #[0-9a-f]{10}\] run: git log — raw output from before/);
    expect(recalled).toContain(`: ${"    "}${GIT_LOG_FAILURE_LINE}`);

    // 4. recall by match lists the run by its command line.
    const listed = toolResultTexts(provider.requests[3]!).at(-1) ?? "";
    expect(listed).toMatch(/1 of 1 tool results/);
    expect(listed).toContain("git log");

    // 5. recall by the placeholder id with raw returns the pre-filter text, first lines verbatim.
    const byId = toolResultTexts(provider.requests[4]!).at(-1) ?? "";
    const rawLines = gitLogOutput().split("\n");
    expect(byId).toContain("raw output from before the condensed-milk filter");
    expect(byId).toContain(`Lines 1-4 of ${rawLines.length}`);
    expect(byId.endsWith(`\n\n${rawLines.slice(0, 4).join("\n")}`)).toBe(true);

    // 6. Sections render the same bytes on every request: Durable appends a section patch only
    // when a rendered text changes, so all four requests carry the first request's one patch.
    const first = sectionPatches(provider.requests[0]!.messages);
    expect(first).toEqual([
      {
        caveman: `<caveman>\n${cavemanText("lite")}\n</caveman>`,
        condensed_milk: `<condensed_milk>\n${EXPLAINER_TEXT}\n</condensed_milk>`,
      },
    ]);
    for (const request of provider.requests)
      expect(sectionPatches(request.messages)).toEqual(first);
  });

  it("recall returns a call's arguments as written, not the file on disk (M3 slice 10)", async () => {
    const provider = createScriptedProvider();
    const content = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join("\n");
    let id = "";
    provider.enqueue(
      callTools(toolCall("write", { path: "w.ts", content }, "call-1")),
      async (request) => {
        // The file changes on disk after the call; recall must still return what was written.
        await writeFile(join(dir, "w.ts"), "changed later");
        const sent = request.messages.find(
          (m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall"),
        );
        id = argsId("call-1", sent?.timestamp);
        return callTools(toolCall("recall", { id: `#${id}`, grep: "^line 150$" }, "call-2"));
      },
      () => callTools(toolCall("recall", { id: `#${id}`, offset: 4, limit: 3 }, "call-3")),
      answer("done"),
    );
    const conversation = await openConversation(provider);
    await ask(conversation, "write w.ts");

    const grepped = toolResultTexts(provider.requests[2]!).at(-1) ?? "";
    expect(grepped).toMatch(
      new RegExp(`^\\[cm-recall #${id}\\] write: w\\.ts \\(arguments\\) — arguments as first sent`),
    );
    expect(grepped).toContain("line 150");
    expect(grepped).not.toContain("changed later");

    // argsText gives each string a section: `--- path (1 lines) ---`, `w.ts`, then
    // `--- content (300 lines) ---` and the content's lines from line 4.
    const paged = toolResultTexts(provider.requests[3]!).at(-1) ?? "";
    expect(paged.endsWith("\n\nline 1\nline 2\nline 3")).toBe(true);
  });

  it("recall in a fork returns the parent's raw output by sha and by id (#16)", async () => {
    const provider = createScriptedProvider();
    let sha = "";
    // Parent: a filtered run, its answer, then a later turn the fork anchors on.
    provider.enqueue(
      callTools(toolCall("run", { argv: ["git", "log"] }, "call-1")),
      (request) => {
        const shown = toolResultTexts(request).at(-1) ?? "";
        sha = /\[raw: ([0-9a-f]{64})\]$/.exec(shown)?.[1] ?? "";
        return answer("logged");
      },
      answer("later"),
    );
    const parent = await openConversation(provider);
    await ask(parent, "show the log");
    await ask(parent, "anything else?");
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    const parentEntries = await parent.entries({ order: "descending" }, 1, undefined, ctx);
    const anchor = parentEntries.items[0];
    if (anchor === undefined) throw new Error("parent has no entries");
    expect(anchor.model?.[0]).toMatchObject({ role: "assistant" });

    // Fork from the parent's last entry, which is after the filtered tool result.
    const fork = await parent.fork(anchor.id, { ownership: { kind: "ownerless" } }, ctx);
    expect(fork.id).not.toBe(parent.id);
    const parentRequests = provider.requests.length;
    provider.enqueue(
      callTools(toolCall("recall", { id: sha, limit: 4 }, "fork-1")),
      callTools(toolCall("recall", { match: "git log" }, "fork-2")),
      (request) => {
        const id = /#([0-9a-f]{10})/.exec(toolResultTexts(request).at(-1) ?? "")?.[1] ?? "";
        return callTools(toolCall("recall", { id, raw: true, limit: 4 }, "fork-3"));
      },
      answer("recalled"),
    );
    await ask(fork, "recall the log");

    const rawLines = gitLogOutput().split("\n");
    const firstRawLines = `\n\n${rawLines.slice(0, 4).join("\n")}`;
    const [bySha, listed, byId] = provider.requests
      .slice(parentRequests + 1)
      .map((request) => toolResultTexts(request).at(-1) ?? "");
    // By sha: the parent's result owns the blob, so the fork gets its raw text.
    expect(bySha).toMatch(/^\[cm-recall #[0-9a-f]{10}\] run: git log — raw output from before/);
    expect(bySha?.endsWith(firstRawLines)).toBe(true);
    // The fork's history lists the parent's run by its command line.
    expect(listed).toMatch(/1 of 1 tool results/);
    // By the 10-hex id (no `#`): the same raw text.
    expect(byId).toContain("raw output from before the condensed-milk filter");
    expect(byId).toContain(`Lines 1-4 of ${rawLines.length}`);
    expect(byId?.endsWith(firstRawLines)).toBe(true);
  });

  it("filters env output and writes no blob", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(callTools(toolCall("run", { argv: ["env"] }, "call-1")), answer("done"));
    const conversation = await openConversation(provider);
    await ask(conversation, "show env");

    const shown = toolResultTexts(provider.requests[1]!).at(-1) ?? "";
    expect(shown).not.toContain(ENV_SECRET);
    expect(shown.length).toBeLessThan(envOutput().length);
    expect(await blobNames()).toEqual([]);
  });
});
