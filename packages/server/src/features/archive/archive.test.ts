/**
 * S45: a server that starts with pi as the default engine archives the Durable trees it finds. The
 * archive holds what the Durable path served before the restart, the backup matches the harness,
 * and the archived tree refuses writes.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ApiErrorSchema, ListThreadsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { ArchivedRootsResponseSchema } from "@pi-canopy/shared/archive/archive-api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { buildGraph, graphOptionsFor } from "@/features/sync/graph";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  threadOf,
} from "@/features/threads/views/testing/composed-server";
import {
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { ArchiveReader } from "./archive-reader";
import { exportDurableTrees } from "./export-durable";
import { durableSource } from "./durable-source";

const ctx = BACKGROUND_CONTEXT;
const ViewEntriesSchema = z.object({ entries: z.array(z.unknown()) });
let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-archive-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(newTreeEngine: "durable" | "pi"): Promise<ComposedServer> {
  const booted = await bootComposed({ dir, provider, newTreeEngine });
  open.push(booted);
  return booted;
}

/** What the Durable path serves for the tree: list rows, graph and every thread's whole view. */
async function served(booted: ComposedServer, rootId: string) {
  const res = await callApi(booted, "GET", "/threads?archived=true");
  const rows = ListThreadsResponseSchema.parse(res.json).threads.filter(
    (row) => row.rootId === rootId,
  );
  const graph = buildGraph(
    booted.threads.projection(),
    graphOptionsFor({ defaultModelId: undefined, shortName: (id) => id }),
  );
  const views = new Map<string, unknown>();
  for (const row of rows) {
    const conversation = await booted.server.harness.conversation(
      threadOf(booted, row.id).conversationId,
      ctx,
    );
    const watch = await conversation!.watch(ctx, { min: 10_000 });
    views.set(row.id, watch.value);
    await watch.stop();
  }
  return { rows, nodes: [...graph.nodes.values()].filter((n) => n.rootId === rootId), views };
}

describe("archiving the Durable trees (S45)", { timeout: 60_000 }, () => {
  it("backs up, exports what Durable served, and refuses writes after a pi start", async () => {
    const before = await boot("durable");
    const project = await addProject(before, dir);
    const rootId = await createRoot(before, project);
    const branchId = await addBranch(before, rootId, { title: "Login", mode: "discuss" });
    const expected = await served(before, rootId);
    expect(expected.rows.map((row) => row.id).toSorted()).toEqual([branchId, rootId].toSorted());
    await before.server.close();
    open.splice(0);

    const after = await boot("pi");
    await after.archive.exported();

    // The backup holds the harness.
    const backups = readdirSync(join(dir, "data", "backup"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^harness-.*\.sqlite$/);

    // The archive holds what the Durable path served.
    const reader = new ArchiveReader(after.engine.store());
    const tree = reader.tree(rootId);
    expect(tree?.rows).toEqual(expected.rows);
    expect(tree?.nodes).toEqual(expected.nodes);
    expect(tree?.title).toBe("Feature root");
    expect(tree?.projectId).toBe(project.id);
    for (const [threadId, view] of expected.views) {
      const archived = reader.thread(threadId);
      expect(archived?.value).toEqual(view);
      expect(archived?.entries).toBe(ViewEntriesSchema.parse(view).entries.length);
    }

    // The web learns the tree is archived.
    const roots = await callApi(after, "GET", "/archive/roots");
    expect(ArchivedRootsResponseSchema.parse(roots.json).roots).toEqual([
      expect.objectContaining({ rootId, projectId: project.id, title: "Feature root" }),
    ]);

    // Writes are refused; reads still work.
    for (const threadId of [rootId, branchId]) {
      const send = await callApi(after, "POST", `/threads/${threadId}/messages`, {
        requestId: nextRequestId(),
        text: "one more thing",
      });
      expect(send.status).toBe(409);
      expect(ApiErrorSchema.parse(send.json).error.code).toBe("read_only");
    }
    const remove = await callApi(after, "DELETE", `/threads/${rootId}`);
    expect(remove.status).toBe(409);
    expect((await callApi(after, "GET", `/threads/${rootId}/stats`)).status).toBe(200);
    expect(provider.pending()).toBe(0);
  });

  it("skips archived roots and leaves an incomplete root unarchived", async () => {
    const booted = await boot("durable");
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    const store = booted.engine.store();
    const source = durableSource({
      harness: booted.server.harness,
      projection: booted.threads.projection(),
      plans: booted.threads.plans(),
      rows: () => booted.threads.rows(),
      graphOptions: graphOptionsFor({ defaultModelId: undefined, shortName: (id) => id }),
      context: ctx,
    });
    const now = () => 1;

    // A view that misses its first entry fails the root, which stays writable.
    const cut = await exportDurableTrees({
      store,
      now,
      source: {
        ...source,
        thread: async (id) => {
          const whole = await source.thread(id);
          return whole && { ...whole, value: { ...(whole.value as object), before: 1 } };
        },
      },
    });
    expect(cut.exported).toEqual([]);
    expect(cut.failed).toEqual([{ rootId, reason: expect.stringContaining("first entry") }]);
    expect(new ArchiveReader(store).rootIds().size).toBe(0);

    const first = await exportDurableTrees({ store, now, source });
    expect(first.exported).toEqual([{ rootId, threads: 1 }]);
    const again = await exportDurableTrees({ store, now, source });
    expect(again).toEqual({ exported: [], skipped: 1, failed: [] });
  });
});
