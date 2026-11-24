/**
 * `propose_threads` (FR-15) and the `canopy_context` siblings (FR-19) through a real server and
 * Harness with the scripted faux provider. The crash rerun is in `propose-crash.test.ts`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import {
  PROPOSE_THREADS_TOOL_NAME,
  ProposeThreadsResultSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { CANOPY_CONTEXT_SECTION_KEY } from "./canopy-context";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-propose-");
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

async function boot(): Promise<RunsServer> {
  const booted = await bootRunsServer({ dir, provider: provider.provider });
  open.push(booted);
  return booted;
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

/** A root whose first message makes the model call `propose_threads` with `args`. */
async function rootProposing(booted: RunsServer, args: Parameters<typeof toolCall>[1]) {
  provider.enqueue(callTools(toolCall(PROPOSE_THREADS_TOOL_NAME, args)), answer("proposed"));
  const res = await callApi(booted, "POST", "/roots", {
    requestId: "root",
    title: "Root",
    repoPath: repo.path,
    message: "split this up",
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
  await waitIdle(booted, rootId);
  return rootId;
}

/** The newest `canopy_context` section text sent in `messages`. */
function canopyContext(messages: readonly Message[]): string {
  const patches = messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined ? [m.sections] : [],
  );
  return patches.flatMap((patch) => patch[CANOPY_CONTEXT_SECTION_KEY] ?? []).at(-1) ?? "";
}

describe("propose_threads (FR-15)", () => {
  it("creates DRAFT branches in the caller's open group with dependsOnTitles resolved", async () => {
    const booted = await boot();
    const rootId = await rootProposing(booted, {
      threads: [
        { title: "Wire API", brief: "Add the route", mode: "build", dependsOnTitles: ["Schema"] },
        { title: "Schema", brief: "Define the table", mode: "discuss" },
      ],
    });

    const projection = booted.threads.projection();
    const groups = projection.forkGroups(rootId);
    expect(groups).toHaveLength(1);
    const group = groups[0];
    const rows = (group?.branchIds ?? []).map((id) => ({ id, doc: projection.thread(id)?.doc }));
    // Dependencies first: Schema is created before Wire API.
    expect(rows.map((row) => row.doc?.title)).toEqual(["Schema", "Wire API"]);
    const [schema, wire] = rows;
    expect(schema?.doc).toMatchObject({
      kind: "side_quest",
      lifecycle: "draft",
      parentId: rootId,
      brief: "Define the table",
      mode: "discuss",
      dependsOn: [],
      forkGroupId: group?.id,
    });
    expect(wire?.doc).toMatchObject({ lifecycle: "draft", mode: "build", dependsOn: [schema?.id] });
    expect(projection.status(wire?.id ?? "")).toEqual({ kind: "waiting_on_sibling" });

    // The tool result names the branches in call order.
    const toolResult = toolResultTexts(provider.requests[1]!)[0];
    expect(toolResult).toContain(`${wire?.id}: Wire API`);
    expect(toolResult).toContain(`${schema?.id}: Schema`);
  });

  it("returns the created ids in the tool result details", async () => {
    const booted = await boot();
    const rootId = await rootProposing(booted, {
      threads: [{ title: "Only", brief: "b", mode: "discuss" }],
    });
    const thread = booted.threads.projection().thread(rootId);
    const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
    const list = (await conversation!.entries({ order: "ascending" }, 500, undefined, ctx)).items;
    const details = list.flatMap((entry) => {
      const message = entry.model?.[0];
      return message?.role === "toolResult" ? [message.details] : [];
    });
    const parsed = ProposeThreadsResultSchema.parse(details[0]);
    expect(parsed.threads).toEqual([{ threadId: expect.any(String), title: "Only" }]);
    expect(booted.threads.projection().thread(parsed.threads[0]!.threadId)?.doc.forkGroupId).toBe(
      parsed.forkGroupId,
    );
  });

  it("an unknown dependsOnTitle is a tool error and creates nothing", async () => {
    const booted = await boot();
    const rootId = await rootProposing(booted, {
      threads: [
        { title: "A", brief: "a", mode: "discuss" },
        { title: "B", brief: "b", mode: "discuss", dependsOnTitles: ["Nope"] },
      ],
    });
    expect(toolResultTexts(provider.requests[1]!)[0]).toBe('"B": no sibling has the title "Nope"');
    expect(booted.threads.projection().forkGroups(rootId)).toEqual([]);
  });
});

describe("canopy_context siblings (FR-19)", () => {
  it("shows a branch its fork-group siblings with lifecycle statuses and Done summaries", async () => {
    const booted = await boot();
    provider.enqueue(answer("root answer"));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: "root",
      title: "Root",
      repoPath: repo.path,
      message: "start",
    });
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await waitIdle(booted, rootId);
    const ids: string[] = [];
    for (const title of ["Left", "Right", "Up"]) {
      const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
        requestId: `fork-${title}`,
        title,
      });
      ids.push(CreatedThreadResponseSchema.parse(fork.json).threadId);
    }
    const [left, right, up] = ids;
    await callApi(booted, "POST", `/threads/${right}/complete`, {
      requestId: "c",
      summary: "Right is better.",
    });
    await callApi(booted, "POST", `/threads/${up}/drop`, { requestId: "d" });

    provider.enqueue(answer("on it"));
    const sent = await callApi(booted, "POST", `/threads/${left}/messages`, {
      requestId: "m",
      text: "go",
    });
    expect(sent.status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    const system = canopyContext(provider.requests[1]!.messages);
    expect(system).toContain(
      'Fork-group siblings:\n- "Right" (Done) — Right is better.\n- "Up" (Dropped)',
    );
    expect(system).not.toContain('"Left" (');
  });
});
