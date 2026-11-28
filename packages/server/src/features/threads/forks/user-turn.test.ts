import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineTool } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { openToolHarness, type ToolHarness } from "@/features/runs/tools/testing/tool-harness";
import { answer, callTools, toolCall } from "@/lib/durable/testing/scripted-provider";
import { recordUserSend, userInRun } from "./user-turn";

const context = BACKGROUND_CONTEXT;

describe("userInRun (U7 approval)", () => {
  let dir: string | undefined;
  let open: ToolHarness | undefined;
  afterEach(async () => {
    await open?.close();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  });

  async function setup() {
    dir = await mkdtemp(join(tmpdir(), "user-turn-"));
    const seen: boolean[] = [];
    let h: ToolHarness | undefined;
    const probe = defineTool({
      name: "probe",
      description: "probe",
      parameters: z.object({}),
      async execute() {
        if (h === undefined) throw new Error("no harness");
        seen.push(await check(h));
        return { output: [{ type: "text", text: "ok" }] };
      },
    });
    h = await openToolHarness({ dir, tools: [probe] });
    open = h;
    return { h, seen };
  }

  function check(h: ToolHarness): Promise<boolean> {
    return userInRun({
      harness: h.harness,
      projection: { thread: () => ({ conversationId: h.conversation.id }) },
      threadId: "t",
      context,
    });
  }

  async function run(h: ToolHarness, requestId: string, n: number): Promise<void> {
    h.provider.enqueue(callTools(toolCall("probe", {}, `call-${n}`)), answer("done"));
    const submission = await h.conversation.submit(
      { type: "input", content: "go", requestId },
      context,
    );
    expect((await submission.wait(context)).status).toBe("done");
  }

  it("is true inside the run the user's message started, false once it ends", async () => {
    const { h, seen } = await setup();
    await recordUserSend({ harness: h.harness, threadId: "t", requestId: "r1", context });
    await run(h, "r1", 1);
    expect(seen).toEqual([true]);
    expect(await check(h)).toBe(false);
  });

  it("is false in a run the server started", async () => {
    const { h, seen } = await setup();
    await recordUserSend({ harness: h.harness, threadId: "t", requestId: "r1", context });
    await run(h, "r1", 1);
    await run(h, "server-wake", 2);
    expect(seen).toEqual([true, false]);
  });

  it("is false when the user never wrote", async () => {
    const { h, seen } = await setup();
    await run(h, "server-wake", 1);
    expect(seen).toEqual([false]);
  });
});
