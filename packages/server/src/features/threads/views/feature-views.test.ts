/**
 * LF.12 row fields through the live server's composition (`composeFeatures`): `feature` on a
 * feature root (FR-I6, FR-M3), `driver` with its progress (FR-I12), and `pendingCompletion` from
 * `propose_complete` until the driver is Done (FR-I11).
 */
import {
  CreatedThreadResponseSchema,
  ListRootsResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import {
  PROPOSE_COMPLETE_TOOL_NAME,
  WRITE_SUMMARY_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  waitIdle,
  writeThread,
} from "./testing/composed-server";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-feature-views-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<ComposedServer> {
  const booted = await bootComposed({ dir, provider });
  open.push(booted);
  return booted;
}

async function startDriver(booted: ComposedServer, projectId: string): Promise<string> {
  provider.enqueue(answer("noted"));
  const res = await callApi(booted, "POST", `/projects/${projectId}/improve`, {
    requestId: nextRequestId(),
    text: "Improve the login flow",
  });
  expect(res.status).toBe(201);
  const { threadId } = CreatedThreadResponseSchema.parse(res.json);
  await waitIdle(booted, provider, threadId);
  return threadId;
}

async function row(booted: ComposedServer, threadId: string): Promise<ChatListItem> {
  const res = await callApi(booted, "GET", "/threads");
  const found = ListThreadsResponseSchema.parse(res.json).threads.find((t) => t.id === threadId);
  if (found === undefined) throw new Error(`no row ${threadId}`);
  return found;
}

describe("feature on a feature root (FR-I6, FR-M3)", { timeout: 30_000 }, () => {
  it("is present only on the feature root, with the merge and cleanup state", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const plain = await createRoot(booted, project);
    const featureRoot = await createRoot(booted, project);
    await writeThread(booted, featureRoot, (doc) => {
      doc.featureOf = "42";
      doc.featureBranch = "canopy/feat-login";
      doc.featureBase = "main";
    });
    const roots = async () =>
      ListRootsResponseSchema.parse((await callApi(booted, "GET", "/roots")).json).roots;
    await vi.waitFor(async () =>
      expect((await roots()).find((r) => r.id === featureRoot)?.feature).toEqual({
        of: "42",
        branch: "canopy/feat-login",
        base: "main",
        mergeState: "none",
        progress: { done: 0, total: 0, needsYou: 0 },
        // A root with featureOf and a branch reads as HEAD-led (tree-roles FR-R7).
        lead: "head",
      }),
    );
    expect((await roots()).find((r) => r.id === plain)).not.toHaveProperty("feature");
    expect((await roots()).find((r) => r.id === plain)?.projectId).toBe(project.id);

    await writeThread(booted, featureRoot, (doc) => {
      doc.mergeState = "conflict";
      doc.mergeConflictFiles = ["a.txt"];
      doc.cleanup = "offered";
    });
    await vi.waitFor(async () =>
      expect((await roots()).find((r) => r.id === featureRoot)?.feature).toEqual({
        of: "42",
        branch: "canopy/feat-login",
        base: "main",
        mergeState: "conflict",
        conflictFiles: ["a.txt"],
        cleanup: "offered",
        progress: { done: 0, total: 0, needsYou: 0 },
        lead: "head",
      }),
    );
  });
});

describe(
  "progress on a feature root's feature (Merge into base readiness)",
  { timeout: 30_000 },
  () => {
    it("counts live nodes, HEAD excluded, and done goes up when a node completes", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      const rootId = await createRoot(booted, project);
      await writeThread(booted, rootId, (doc) => {
        doc.featureOf = "42";
        doc.featureBranch = "canopy/feat-login";
      });
      const first = await addBranch(booted, rootId, { title: "Node A", mode: "discuss" });
      await addBranch(booted, rootId, { title: "Node B", mode: "discuss" });
      const progress = async () =>
        ListRootsResponseSchema.parse((await callApi(booted, "GET", "/roots")).json).roots.find(
          (r) => r.id === rootId,
        )?.feature?.progress;
      await vi.waitFor(async () =>
        expect(await progress()).toEqual({ done: 0, total: 2, needsYou: 0 }),
      );

      await writeThread(booted, first, (doc) => {
        doc.lifecycle = "completed";
      });
      await vi.waitFor(async () =>
        expect(await progress()).toEqual({ done: 1, total: 2, needsYou: 0 }),
      );
    });

    it("leaves a dropped node out, so a feature whose other nodes are done can merge", async () => {
      const booted = await boot();
      const project = await addProject(booted, dir);
      const rootId = await createRoot(booted, project);
      await writeThread(booted, rootId, (doc) => {
        doc.featureOf = "42";
        doc.featureBranch = "canopy/feat-login";
      });
      const kept = await addBranch(booted, rootId, { title: "Node A", mode: "discuss" });
      const dropped = await addBranch(booted, rootId, { title: "Node B", mode: "discuss" });
      await writeThread(booted, kept, (doc) => {
        doc.lifecycle = "completed";
      });
      await writeThread(booted, dropped, (doc) => {
        doc.lifecycle = "dropped";
      });
      const progress = async () =>
        ListRootsResponseSchema.parse((await callApi(booted, "GET", "/roots")).json).roots.find(
          (r) => r.id === rootId,
        )?.feature?.progress;
      await vi.waitFor(async () =>
        expect(await progress()).toEqual({ done: 1, total: 1, needsYou: 0, dropped: 1 }),
      );
    });
  },
);

describe("driver on a driver row (FR-I2, FR-I12)", { timeout: 30_000 }, () => {
  it("counts the feature root's nodes, and done goes up when a node goes Done", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const driverId = await startDriver(booted, project.id);
    expect((await row(booted, driverId)).driver).toEqual({ waves: 0, autoWake: true });
    expect((await row(booted, driverId)).projectId).toBe(project.id);

    const rootId = await createRoot(booted, project);
    expect(await row(booted, rootId)).not.toHaveProperty("driver");
    const first = await addBranch(booted, rootId, { title: "Node A", mode: "discuss" });
    const second = await addBranch(booted, rootId, { title: "Node B", mode: "discuss" });
    await writeThread(booted, driverId, (doc) => {
      doc.featureRootId = rootId;
      doc.waves = 1;
    });
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).driver).toEqual({
        featureRootId: rootId,
        waves: 1,
        autoWake: true,
        progress: { done: 0, total: 2, needsYou: 0 },
      }),
    );

    await writeThread(booted, first, (doc) => {
      doc.lifecycle = "completed";
    });
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).driver?.progress).toEqual({
        done: 1,
        total: 2,
        needsYou: 0,
      }),
    );

    // A dropped node is settled and lands nothing: it leaves the count instead of holding it at 1/2.
    await writeThread(booted, second, (doc) => {
      doc.lifecycle = "dropped";
    });
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).driver?.progress).toEqual({
        done: 1,
        total: 1,
        needsYou: 0,
        dropped: 1,
      }),
    );
  });
});

describe("pendingCompletion on a driver row (FR-I11)", { timeout: 30_000 }, () => {
  it("appears after propose_complete and clears once feature-complete makes the driver Done", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const driverId = await startDriver(booted, project.id);
    expect(await row(booted, driverId)).not.toHaveProperty("pendingCompletion");

    provider.enqueue(
      callTools(toolCall(PROPOSE_COMPLETE_TOOL_NAME, { summary: "Login flow improved" })),
      answer("confirm when ready"),
    );
    const sent = await callApi(booted, "POST", `/threads/${driverId}/messages`, {
      requestId: nextRequestId(),
      text: "all done?",
      mode: "discuss",
    });
    expect(sent.status).toBe(202);
    await waitIdle(booted, provider, driverId);
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).pendingCompletion).toEqual({
        summary: "Login flow improved",
      }),
    );

    provider.enqueue(
      callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Shipped: login. Open: none." })),
    );
    const confirmed = await callApi(booted, "POST", `/threads/${driverId}/feature-complete`, {
      requestId: nextRequestId(),
    });
    expect(confirmed.status).toBe(200);
    await waitIdle(booted, provider, driverId);
    await vi.waitFor(async () => {
      const done = await row(booted, driverId);
      expect(done.lifecycle).toBe("completed");
      expect(done).not.toHaveProperty("pendingCompletion");
    });
  });
});
