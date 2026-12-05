/**
 * `propose_threads` (FR-15) and the `canopy_context` siblings (FR-19) through a real server and
 * Harness with the scripted faux provider. The crash rerun is in `propose-crash.test.ts`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { createBlobStore, isBlobSha } from "@/features/context-economy/blob-store";
import { referencedAttachmentShas } from "@/features/context-economy/attached-blob-shas";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  PlanResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import {
  proposeThreadsResultText,
  PROPOSE_THREADS_TOOL_NAME,
  ProposePlanResultSchema,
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
  const booted = await bootRunsServer({ dir, provider: provider.provider, withPlans: true });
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
  it("writes one pending plan with the node tree and creates no thread", async () => {
    const booted = await boot();
    const rootId = await rootProposing(booted, {
      threads: [
        { title: "Schema", brief: "Define the table", mode: "discuss", key: "schema" },
        {
          title: "Wire API",
          brief: "Add the route",
          mode: "build",
          parent: { kind: "branch", key: "schema" },
          tags: ["API Work"],
          owns: ["server/api"],
          accept: ["pnpm test"],
        },
        // A discuss node groups two or more nodes (K3).
        {
          title: "Wire UI",
          brief: "Add the form",
          mode: "build",
          parent: { kind: "branch", key: "schema" },
          owns: ["web/form"],
          accept: ["pnpm test"],
        },
      ],
    });

    const projection = booted.threads.projection();
    expect(projection.forkGroups(rootId)).toEqual([]);
    expect(projection.threads().filter((t) => t.doc.parentId !== null)).toEqual([]);
    const plans = booted.threads.plans().list(rootId);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      threadId: rootId,
      state: "pending",
      branches: [
        { key: "schema", title: "Schema", mode: "discuss", dependsOn: [], tags: [] },
        {
          key: "b2",
          title: "Wire API",
          brief: "Add the route",
          mode: "build",
          parent: { kind: "branch", key: "schema" },
          dependsOn: [],
          tags: ["api-work"],
          owns: ["server/api"],
          accept: ["pnpm test"],
        },
        { key: "b3", title: "Wire UI", parent: { kind: "branch", key: "schema" } },
      ],
    });
    expect(toolResultTexts(provider.requests[1]!)[0]).toBe(proposeThreadsResultText(plans[0]!.id));
  });

  it("refuses dependsOnTitles: order comes from nesting (thread-structure FR-P1)", async () => {
    const booted = await boot();
    await rootProposing(booted, {
      threads: [
        { title: "A", brief: "a", mode: "discuss" },
        { title: "B", brief: "b", mode: "discuss", dependsOnTitles: ["A"] },
      ],
    });
    expect(toolResultTexts(provider.requests[1]!)[0]).toContain("dependsOnTitles");
    expect(booted.threads.plans().all()).toEqual([]);
  });

  it("stores attached files, untracked ones included, and the brief points at them", async () => {
    await repo.write(".pi/proto.js", "one\ntwo\nthree\nfour\n");
    const booted = await boot();
    await rootProposing(booted, {
      threads: [
        {
          title: "Port",
          brief: "Port the prototype.",
          mode: "build",
          owns: ["web/port"],
          accept: ["pnpm test"],
          attach: [{ path: ".pi/proto.js", from: 2, to: 3 }],
        },
      ],
    });
    const [plan] = booted.threads.plans().all();
    const brief = plan?.branches[0]?.brief ?? "";
    expect(brief.startsWith("Port the prototype.\n")).toBe(true);
    // Node context rec #4: the brief lists the stored copy for `recall`, not the text itself.
    expect(brief).toContain("## Attached files: 1, stored for recall");
    expect(brief).toMatch(
      /- `\.pi\/proto\.js`, lines 2-3 of 4\. REQUIRED: recall\(\{ "id": "[0-9a-f]{64}" \}\) before you start\./,
    );
    expect(brief).not.toContain("two\nthree");
    expect(plan?.branches[0]).not.toHaveProperty("attach");
  });

  it("NC6: a launched plan keeps the attachment refs as data on the plan branch and the thread", async () => {
    await repo.write(".pi/proto.js", "one\ntwo\nthree\nfour\n");
    const booted = await boot();
    await rootProposing(booted, {
      threads: [
        {
          title: "Port",
          brief: "Port the prototype.",
          mode: "discuss",
          attach: [{ path: ".pi/proto.js", from: 2, to: 3, purpose: "the part to port" }],
        },
        { title: "Plain", brief: "No files.", mode: "discuss" },
      ],
    });
    const [plan] = booted.threads.plans().all();
    if (plan === undefined) throw new Error("no plan");
    const refs = plan.branches[0]?.attached ?? [];
    expect(refs).toEqual([
      {
        path: ".pi/proto.js",
        from: 2,
        to: 3,
        lines: 4,
        sha: expect.stringMatching(/^[0-9a-f]{64}$/),
        purpose: "the part to port",
      },
    ]);
    expect(plan.branches[1]).not.toHaveProperty("attached");
    // The brief prose is NC4's, unchanged: it still names the same sha.
    expect(plan.branches[0]?.brief).toContain(`recall({ "id": "${refs[0]?.sha}" })`);

    const res = await callApi(booted, "POST", `/plans/${plan.id}/launch`, { requestId: "l1" });
    expect(res.status).toBe(200);
    const launched = PlanResponseSchema.parse(res.json).plan;
    if (launched.state !== "launched") throw new Error(`plan is ${launched.state}`);
    const [portId, plainId] = launched.branches.map((b) => b.thread?.id);
    if (portId === undefined || plainId === undefined) throw new Error("a branch has no thread");
    const projection = booted.threads.projection();
    expect(projection.thread(portId)?.doc.attached).toEqual(refs);
    expect(projection.thread(plainId)?.doc.attached).toBeUndefined();

    // Each stored sha opens its excerpt in the blob store.
    const blobs = createBlobStore({ dataDir: booted.dataDir });
    for (const ref of refs) {
      if (!isBlobSha(ref.sha)) throw new Error(`not a blob sha: ${ref.sha}`);
      expect(await blobs.get(ref.sha)).toBe("two\nthree");
    }
    // The sweep's mark input finds them from the threads alone.
    expect(referencedAttachmentShas({ threads: projection.threads() })).toEqual(
      new Set(refs.map((ref) => ref.sha)),
    );
  });

  it("refuses an attached file outside the repository and writes no plan", async () => {
    const booted = await boot();
    await rootProposing(booted, {
      threads: [
        {
          title: "Port",
          brief: "b",
          mode: "build",
          owns: ["web/port"],
          accept: ["pnpm test"],
          attach: [{ path: "../data/harness.sqlite" }],
        },
      ],
    });
    expect(toolResultTexts(provider.requests[1]!)[0]).toContain('"Port": attach "../data/');
    expect(booted.threads.plans().all()).toEqual([]);
  });

  it("stores a thread parent's title in the plan (F48)", async () => {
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
    const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: "fork-existing",
      title: "Existing",
    });
    const existingId = CreatedThreadResponseSchema.parse(fork.json).threadId;

    provider.enqueue(
      callTools(
        toolCall(PROPOSE_THREADS_TOOL_NAME, {
          threads: [
            {
              title: "Under",
              brief: "u",
              mode: "build",
              owns: ["under"],
              accept: ["pnpm test"],
              parent: { kind: "thread", threadId: existingId },
            },
          ],
        }),
      ),
      answer("proposed"),
    );
    await callApi(booted, "POST", `/threads/${rootId}/messages`, { requestId: "m", text: "go" });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
    await waitIdle(booted, rootId);
    const [plan] = booted.threads.plans().list(rootId);
    expect(plan?.branches[0]?.parent).toEqual({
      kind: "thread",
      threadId: existingId,
      title: "Existing",
    });
  });

  it("returns the plan id and branch keys in the tool result details", async () => {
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
    const parsed = ProposePlanResultSchema.parse(details[0]);
    expect(parsed.branches).toEqual([{ key: "b1", title: "Only" }]);
    expect(booted.threads.plans().get(parsed.planId)?.threadId).toBe(rootId);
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
    const listed =
      /Fork-group siblings:\n- "Right" \(thread:(\S+), Done\) — Right is better\.\n- "Up" \(thread:(\S+), Dropped\)/.exec(
        system,
      );
    expect(listed).not.toBeNull();
    // Short ids (W12.5): a prefix of each thread's id.
    expect(right!.startsWith(listed![1]!)).toBe(true);
    expect(up!.startsWith(listed![2]!)).toBe(true);
    expect(system).not.toContain('- "Left" (');
  });
});
