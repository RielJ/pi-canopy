/**
 * Tree-roles FR-T10 and AC-9: a fork of the Improve driver is a plain Discuss thread. Its requests
 * carry no driver tools, while the driver's own requests keep them.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  LAUNCH_PLAN_TOOL_NAME,
  PROPOSE_COMPLETE_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import {
  bootDriverServer,
  conversationOf,
  type DriverServer,
  startDriver,
} from "./testing/driver-server";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let provider: ScriptedProvider;
const open: DriverServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-driver-roles-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function idle(booted: DriverServer, threadId: string) {
  const conversation = await conversationOf(booted, threadId);
  await vi.waitFor(async () => {
    await conversation.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation.waitForIdle(ctx);
}

describe("driver role tools (tree-roles FR-T10, AC-9)", () => {
  it("offers launch_plan to the driver and not to a fork of it", async () => {
    provider.enqueue(answer("noted"));
    const booted = await bootDriverServer({ dir, provider: provider.provider });
    open.push(booted);
    const started = await startDriver(booted, dir);
    await idle(booted, started.threadId);
    const driverTools = provider.requests.at(-1)!.toolNames;
    expect(driverTools).toContain(LAUNCH_PLAN_TOOL_NAME);
    expect(driverTools).toContain(PROPOSE_COMPLETE_TOOL_NAME);

    const fork = await booted.threads.branches().fork({
      parentId: started.threadId,
      requestId: "fork-1",
      title: "A side look",
    });
    if (fork.kind !== "created") throw new Error(`fork: ${fork.kind}`);
    provider.enqueue(answer("looking"));
    const res = await callApi(booted, "POST", `/threads/${fork.threadId}/messages`, {
      requestId: "m-1",
      text: "what else could we try?",
    });
    expect(res.status).toBeLessThan(300);
    await idle(booted, fork.threadId);

    const forkTools = provider.requests.at(-1)!.toolNames;
    expect(forkTools).not.toContain(LAUNCH_PLAN_TOOL_NAME);
    expect(forkTools).not.toContain(PROPOSE_COMPLETE_TOOL_NAME);
    expect(forkTools).toContain("read");
  });
});
