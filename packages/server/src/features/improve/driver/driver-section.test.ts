/**
 * The driver's `feature_driver` section (FR-I3) keeps one catalog snapshot per run, and a run that
 * ends without `afterRun` (aborted or failed) still ends it (F58). Real server and Harness on temp
 * SQLite with the scripted faux provider.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import type { DriverCatalog } from "./catalog";
import { DRIVER_SECTION_KEY } from "./driver";
import {
  bootDriverServer,
  conversationOf,
  type DriverServer,
  startDriver,
} from "./testing/driver-server";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
let booted: DriverServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-driver-section-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  await booted?.server.close();
  booted = undefined;
  await removeDir(dir);
});

async function idle(server: DriverServer, threadId: string) {
  const conversation = await conversationOf(server, threadId);
  await vi.waitFor(async () => {
    await conversation.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation.waitForIdle(ctx);
}

/** The section text in effect for a request: the newest system patch that names `key`. */
function sectionOf(request: CapturedRequest | undefined, key: string): string | undefined {
  return (request?.messages ?? [])
    .flatMap((m) => (m.role === "system" && m.sections !== undefined ? [m.sections] : []))
    .flatMap((patch) => patch[key] ?? [])
    .at(-1);
}

describe("driver section snapshot", () => {
  it("takes a new catalog snapshot after an aborted driver run (F58)", async () => {
    let catalog: DriverCatalog = {
      skills: [{ name: "before", description: "Seen first" }],
      extensions: [],
    };
    booted = await bootDriverServer({
      dir,
      provider: provider.provider,
      catalog: async () => catalog,
    });
    provider.enqueue(answer("noted"));
    const { threadId } = await startDriver(booted, dir);
    await idle(booted, threadId);

    // Run 2 is stopped while its request is in flight; Durable runs no `afterRun` for it.
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return answer("too late");
    });
    const sent = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: "m2",
      text: "go",
    });
    expect(sent.status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    expect(sectionOf(provider.requests[1], DRIVER_SECTION_KEY)).toContain("- before: Seen first");
    const stopped = await callApi(booted, "POST", `/threads/${threadId}/abort`, {
      requestId: "stop",
    });
    expect(stopped.status).toBeLessThan(300);
    await idle(booted, threadId);

    catalog = { skills: [{ name: "after", description: "Added after the abort" }], extensions: [] };
    provider.enqueue(answer("again"));
    const next = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: "m3",
      text: "next",
    });
    expect(next.status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
    const section = sectionOf(provider.requests[2], DRIVER_SECTION_KEY);
    expect(section).toContain("- after: Added after the abort");
    expect(section).not.toContain("- before:");
  });

  it("takes a new catalog snapshot after a failed driver run (F58)", async () => {
    let catalog: DriverCatalog = {
      skills: [{ name: "before", description: "Seen first" }],
      extensions: [],
    };
    booted = await bootDriverServer({
      dir,
      provider: provider.provider,
      catalog: async () => catalog,
    });
    provider.enqueue(answer("noted"));
    const { threadId } = await startDriver(booted, dir);
    await idle(booted, threadId);

    // Run 2 fails: its request is recorded, then the provider throws.
    provider.enqueue(() => {
      throw new Error("provider down");
    });
    const sent = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: "m2",
      text: "go",
    });
    expect(sent.status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    expect(sectionOf(provider.requests[1], DRIVER_SECTION_KEY)).toContain("- before: Seen first");
    await idle(booted, threadId);

    catalog = {
      skills: [{ name: "after", description: "Added after the failure" }],
      extensions: [],
    };
    provider.enqueue(answer("again"));
    const next = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: "m3",
      text: "next",
    });
    expect(next.status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.requests.length).toBeGreaterThanOrEqual(3));
    const section = sectionOf(provider.requests.at(-1), DRIVER_SECTION_KEY);
    expect(section).toContain("- after: Added after the failure");
    expect(section).not.toContain("- before:");
  });
});
