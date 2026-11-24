/**
 * F44: at boot the auto-wake reads a driver awake only when its stored wake doc has `pending`
 * set, so an idle driver can be deleted at once. Real server and Harness on temp SQLite.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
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
