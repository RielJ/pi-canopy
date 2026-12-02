/**
 * `split_request`: a driver splits a request into one driver per feature after the user approves
 * the split on its approval card. Real server and Harness on temp SQLite, the scripted provider.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  SPLIT_REQUEST_TOOL_NAME,
  splitDetail,
  splitDetailParts,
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
import { isDriver } from "../start";
import { splitReason, splitStartRequestId, splitStartText } from "./split-request";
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
  dir = await tempDir("pi-canopy-split-request-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

const PARTS = [
  { title: "Offline sync", brief: "Queue sales while offline and sync them later." },
  { title: "Receipt printer", brief: "Print receipts on the ESC/POS printer." },
  { title: "Staff roles", brief: "Cashier and manager roles with separate permissions." },
];

/** Boot, start a driver, and have it call `split_request` with {@link PARTS}; wait for the card. */
async function parkedSplit() {
  provider.enqueue(answer("noted"));
  const booted = await bootDriverServer({ dir, provider: provider.provider });
  open.push(booted);
  const started = await startDriver(booted, dir, "s-1", "Offline sync, printer and staff roles");
  const conversation = await conversationOf(booted, started.threadId);
  await vi.waitFor(async () => {
    await conversation.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  provider.enqueue(callTools(toolCall(SPLIT_REQUEST_TOOL_NAME, { parts: PARTS }, "split-1")));
  const sent = await callApi(booted, "POST", `/threads/${started.threadId}/messages`, {
    requestId: "m-1",
    text: "yes, split it",
  });
  expect(sent.status).toBeLessThan(300);
  await vi.waitFor(
    () => expect(booted.threads.projection().runtime(started.threadId).approvals).toHaveLength(1),
    { timeout: 10_000 },
  );
  const parked = booted.threads.projection().runtime(started.threadId).approvals[0]!;
  return { booted, started, conversation, parked };
}

/** Every live driver in the Grow root, by its brief. */
function drivers(booted: DriverServer, rootId: string) {
  const projection = booted.threads.projection();
  return projection
    .threads()
    .filter((t) => t.doc.rootId === rootId && isDriver(projection, t.id))
    .map((t) => ({ id: t.id, brief: t.doc.brief }));
}

async function lastToolResult(booted: DriverServer, threadId: string) {
  const conversation = await conversationOf(booted, threadId);
  const entries = (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
  return entries
    .flatMap((entry) => {
      const message = entry.model?.[0];
      return message?.role === "toolResult" && message.toolName === SPLIT_REQUEST_TOOL_NAME
        ? [message]
        : [];
    })
    .at(-1);
}

describe("split_request", () => {
  it("waits for approval, then starts one driver per extra part with its brief", async () => {
    const { booted, started, parked } = await parkedSplit();
    expect(parked).toMatchObject({
      tool: SPLIT_REQUEST_TOOL_NAME,
      reason: splitReason(3),
      detail: "Offline sync (stays here)\nReceipt printer → new driver\nStaff roles → new driver",
    });
    // Nothing starts while the card waits.
    expect(drivers(booted, started.rootId)).toHaveLength(1);

    // The tool's answer, then each new driver's first turn.
    provider.enqueue(answer("split"), answer("printer"), answer("roles"));
    const approved = await callApi(booted, "POST", `/threads/${started.threadId}/approvals`, {
      requestId: "a-1",
      taskId: parked.taskId,
      approve: true,
    });
    expect(approved.status).toBe(202);

    await vi.waitFor(() => expect(drivers(booted, started.rootId)).toHaveLength(3), {
      timeout: 10_000,
    });
    const briefs = drivers(booted, started.rootId)
      .filter((d) => d.id !== started.threadId)
      .map((d) => d.brief);
    expect(briefs.toSorted()).toEqual(
      [
        splitStartText(PARTS[1]!, started.threadId),
        splitStartText(PARTS[2]!, started.threadId),
      ].toSorted(),
    );
    await vi.waitFor(async () => {
      const result = await lastToolResult(booted, started.threadId);
      expect(result?.isError).toBe(false);
      expect(JSON.stringify(result?.content)).toContain("Split done");
    });
  });

  it("starts nothing when the user denies the split", async () => {
    const { booted, started, parked } = await parkedSplit();
    provider.enqueue(answer("kept as one"));
    const denied = await callApi(booted, "POST", `/threads/${started.threadId}/approvals`, {
      requestId: "a-1",
      taskId: parked.taskId,
      approve: false,
    });
    expect(denied.status).toBe(202);
    await vi.waitFor(async () => {
      const result = await lastToolResult(booted, started.threadId);
      expect(JSON.stringify(result?.content)).toContain("The user denied this call");
    });
    expect(drivers(booted, started.rootId)).toHaveLength(1);
  });

  it("lets a message typed while the card waits reach the driver, and starts nothing", async () => {
    const { booted, started, conversation } = await parkedSplit();
    provider.enqueue(answer("renamed"));
    const sent = await callApi(booted, "POST", `/threads/${started.threadId}/messages`, {
      requestId: "m-2",
      text: "call part 2 Printing instead",
      whenBusy: "steer",
    });
    expect(sent.status).toBe(202);

    await vi.waitFor(
      async () => {
        await conversation.waitForIdle(ctx);
        expect(provider.pending()).toBe(0);
      },
      { timeout: 10_000 },
    );
    expect(booted.threads.projection().runtime(started.threadId).approvals).toHaveLength(0);
    const result = await lastToolResult(booted, started.threadId);
    expect(JSON.stringify(result?.content)).toContain("the user sent a message instead");
    expect(drivers(booted, started.rootId)).toHaveLength(1);
  }, 20_000);
});

describe("split helpers", () => {
  it("derives one stable Start request id per thread, call and part", () => {
    expect(splitStartRequestId("7", "call-1", 1)).toBe(splitStartRequestId("7", "call-1", 1));
    expect(splitStartRequestId("7", "call-1", 1)).not.toBe(splitStartRequestId("7", "call-1", 2));
    expect(splitStartRequestId("7", "call-1", 1)).not.toBe(splitStartRequestId("8", "call-1", 1));
  });

  it("lists the parts with the first one staying, and reads them back", () => {
    const detail = splitDetail(PARTS.slice(0, 2));
    expect(detail).toBe("Offline sync (stays here)\nReceipt printer → new driver");
    expect(splitDetailParts(detail)).toEqual([
      { title: "Offline sync", stays: true },
      { title: "Receipt printer", stays: false },
    ]);
  });
});
