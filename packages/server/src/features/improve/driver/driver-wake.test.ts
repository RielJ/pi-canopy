/**
 * F44: at boot the auto-wake reads a driver awake only when its stored wake doc has `pending`
 * set, so an idle driver can be deleted at once. Real server and Harness on temp SQLite.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { createDriverWake, type DriverWake, DriverWakeDocs } from "./driver-wake";
import { bootDriverServer, conversationOf, startDriver } from "./testing/driver-server";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
const cleanup: (() => Promise<void>)[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-driver-wake-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  await removeDir(dir);
});

/** A server whose driver delete check reads `wake`, and an idle driver with a feature root. */
async function idleFeatureDriver({ pending }: { pending: boolean }) {
  let wake: DriverWake | undefined;
  const booted = await bootDriverServer({
    dir,
    provider: provider.provider,
    isDriverAwake: () => wake?.isDriverAwake ?? (() => false),
  });
  cleanup.push(() => booted.server.close());
  provider.enqueue(answer("noted"));
  const started = await startDriver(booted, dir);
  const conversation = await conversationOf(booted, started.threadId);
  await vi.waitFor(async () => {
    await conversation.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  const projection = booted.threads.projection();
  const row = projection.thread(started.threadId)!;
  await booted.server.harness.commit(async (tx) => {
    const doc = await tx.doc(ThreadDocs, row.id, row.doc);
    doc.featureRootId = started.rootId;
    const stored = await tx.doc(DriverWakeDocs, row.id, { pending: false });
    stored.pending = pending;
  }, ctx);
  await vi.waitFor(() =>
    expect(projection.thread(started.threadId)?.doc.featureRootId).toBe(started.rootId),
  );
  // The auto-wake as a restart builds it: a fresh instance over the stored docs.
  const built = createDriverWake({
    harness: booted.server.harness,
    projection,
    waveCap: async () => undefined,
    context: ctx,
  });
  wake = built;
  cleanup.push(async () => {
    built.stop();
    await built.idle();
  });
  return { booted, built, driverId: started.threadId };
}

describe("driver auto-wake at boot (F44)", () => {
  it("reads an idle driver with nothing pending as not awake, so delete passes the guard", async () => {
    const { booted, built, driverId } = await idleFeatureDriver({ pending: false });
    await built.start();
    expect(built.isDriverAwake(driverId)).toBe(false);

    // The driver guard passes the request on. No thread delete route exists yet (F8), so it
    // ends in 404; a driver read as awake would get 409 project_busy here.
    const res = await callApi(booted, "DELETE", `/threads/${driverId}`, {
      requestId: "d-1",
      confirm: "Add dark mode",
    });
    expect(res.status).not.toBe(409);
  }, 30_000);

  it("reads a driver with a stored pending wake as awake until its wake check runs", async () => {
    const { built, driverId } = await idleFeatureDriver({ pending: true });
    await built.start();
    expect(built.isDriverAwake(driverId)).toBe(true);
    // The driver's last message is answered: the check clears `pending` without a turn.
    await built.idle();
    expect(built.isDriverAwake(driverId)).toBe(false);
    expect(provider.pending()).toBe(0);
  }, 30_000);
});

describe("a HEAD-led feature sends its driver nothing (thread-structure FR-D1, AC-B8)", () => {
  /** A driver, its feature root with one node, and the auto-wake running over them. */
  async function featureNode(headLed: boolean, closed = false) {
    const { booted, built, driverId } = await idleFeatureDriver({ pending: false });
    const projection = booted.threads.projection();
    const driver = await conversationOf(booted, driverId);
    const entries = async () =>
      (await driver.entries({ order: "ascending" }, 500, undefined, ctx)).items.length;
    // A root of its own: a fork of the Improve root would read as a driver.
    const improveRoot = projection.thread(projection.thread(driverId)!.doc.rootId)!;
    const created = await callApi(booted, "POST", "/roots", {
      requestId: `root-${String(headLed)}`,
      title: "Tokens feature",
      repoPath: improveRoot.doc.repo!.path,
      projectId: improveRoot.doc.projectId,
    });
    expect(created.status).toBe(201);
    const rootId = CreateRootResponseSchema.parse(created.json).root.id;
    await booted.server.harness.commit(async (tx) => {
      await tx.appendEntry(projection.thread(rootId)!.conversationId, {
        kind: "canopy.test.message",
        model: [{ role: "user", content: "plan", timestamp: 1 }],
      });
      const row = await tx.doc(ThreadDocs, driverId, projection.thread(driverId)!.doc);
      row.featureRootId = rootId;
    }, ctx);
    const forked = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: `fork-${String(headLed)}`,
      title: "Tokens",
    });
    expect(forked.status).toBe(201);
    const nodeId = CreatedThreadResponseSchema.parse(forked.json).threadId;
    await write(rootId, (root) => {
      root.featureOf = driverId;
      root.featureBranch = "canopy/feat-tokens";
      if (headLed) root.lead = "head";
      if (closed) {
        root.archived = true;
        root.closed = {
          outcome: "abandoned",
          reason: null,
          at: 1,
          requestId: "close-1",
          prior: { rootArchived: false, driver: null, tasks: [], autoStart: [] },
        };
      }
    });
    await built.start();
    await built.idle();

    function write(id: string, patch: (row: ThreadDoc) => void) {
      return booted.server.harness.commit(async (tx) => {
        patch(await tx.doc(ThreadDocs, id, projection.thread(id)!.doc));
      }, ctx);
    }
    /** Applies `patch` to the node and lets the auto-wake handle the status it reaches. */
    async function step(patch: (row: ThreadDoc) => void, kind: ThreadStatus["kind"]) {
      await write(nodeId, patch);
      await vi.waitFor(() => expect(projection.status(nodeId)?.kind).toBe(kind));
      await built.idle();
    }
    return { rootId, entries, step, write, idle: () => built.idle() };
  }

  const verdict = (requestId: string) =>
    ({ tag: "tests", feedback: "Tests fail.", at: 1, requestId }) as const;

  it("posts a driver-led node's Done to its driver", async () => {
    const run = await featureNode(false);
    const before = await run.entries();
    await run.step((node) => {
      node.lifecycle = "completed";
      node.summary = "Tokens shipped.";
    }, "done");
    expect(await run.entries()).toBeGreaterThan(before);
  }, 30_000);

  it("posts nothing and wakes nothing for a closed feature", async () => {
    const run = await featureNode(false, true);
    const before = await run.entries();
    const requests = provider.requests.length;
    await run.step((node) => {
      node.lifecycle = "completed";
      node.summary = "Tokens shipped.";
    }, "done");
    expect(await run.entries()).toBe(before);
    expect(provider.requests.length).toBe(requests);
  }, 30_000);

  it("gives the driver no entries and no turns across a HEAD-led run to merge", async () => {
    const run = await featureNode(true);
    const before = await run.entries();
    const requests = provider.requests.length;
    // Needs you (Looping: two verdicts with one tag), then Done once the verdicts clear.
    await run.step((node) => {
      node.lifecycle = "completed";
      node.verdicts = [verdict("j-1"), verdict("j-2")];
    }, "needs_you");
    await run.step((node) => {
      node.verdicts = undefined;
      node.summary = "Tokens shipped.";
    }, "done");
    // The HEAD marks the feature done, then the user merges it.
    await run.write(run.rootId, (root) => {
      root.featureDone = { summary: "Shipped.", at: 2 };
    });
    await run.write(run.rootId, (root) => {
      root.mergeState = "merged";
    });
    await run.idle();
    expect(await run.entries()).toBe(before);
    expect(provider.requests.length).toBe(requests);
  }, 30_000);
});
