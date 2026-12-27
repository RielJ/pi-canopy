/** Side quests of a node on the fake harness, over a real git repo. */
import { SideQuestRequestSchema } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import { createRequestReplays } from "../../create/request-replays";
import { checkComplete } from "../../finish/complete-node";
import { turnResult } from "../../read-model/users-move";
import { openBelow } from "../../children/settle";
import type { ThreadRecord } from "../../records/thread-records";
import {
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createReadTranscript } from "../../side-panel/node-overview";
import { createSideQuests, type SideQuests } from "../side-quest";

let fx: NodeFixture;
let closing: AbortController;
let quests: SideQuests;

function wire(): void {
  closing = new AbortController();
  quests = createSideQuests({
    records: fx.records,
    replays: createRequestReplays({ store: fx.store }),
    registry: fx.registry,
    readTranscript: createReadTranscript({ records: fx.records, registry: fx.registry }),
    signal: closing.signal,
    log: fx.log,
  });
}

async function boot(harness?: FakeHarness): Promise<void> {
  fx = await createNodeFixture(harness);
  wire();
}
beforeEach(() => boot());
afterEach(async () => {
  closing.abort();
  await fx.close();
});

const spinOff = (
  body: Partial<z.input<typeof SideQuestRequestSchema>> = {},
  threadId = fx.headId,
): string =>
  quests.create({
    threadId,
    body: SideQuestRequestSchema.parse({ requestId: "q1", title: "Fix the flake", ...body }),
  }).threadId;

async function say(text: string): Promise<void> {
  fx.nodes.outbox.post({ key: `say:${text}`, threadId: fx.headId, text });
  await fx.nodes.outbox.flush(fx.headId);
  await vi.waitFor(async () => {
    expect(messagesTo(fx, fx.headId)).toContain(text);
    expect(await fx.nodes.sessions.isQuiet(fx.headId)).toBe(true);
  });
}

function thread(id: string): ThreadRecord {
  const found = fx.records.getThread(id);
  if (found === undefined) throw new Error(`no thread ${id}`);
  return found;
}

const briefOf = (id: string, brief: string) =>
  vi.waitFor(() => expect(thread(id).brief).toBe(brief));

describe("side quest", () => {
  it("is a draft whose brief the small model writes from the conversation", async () => {
    await say("The login test is flaky.");
    const oneShot = vi.spyOn(fx.fake, "oneShot");
    oneShot.mockResolvedValue({ ok: true, value: "  Make the login test stable.\n" });
    const id = spinOff({ instruction: "Only the test." });
    expect(thread(id)).toMatchObject({
      parentId: fx.headId,
      kind: "side_quest",
      role: "discuss",
      lifecycle: "draft",
      brief: null,
    });
    await briefOf(id, "Make the login test stable.");
    const input = oneShot.mock.calls[0]?.[0].input;
    expect(input).toContain("User: The login test is flaky.");
    expect(input).toContain("Side quest: Fix the flake\nInstruction: Only the test.");
    expect(messagesTo(fx, fx.headId)).toEqual(["The login test is flaky."]);
  });

  it("takes the user's words when the model writes no brief", async () => {
    await fx.close();
    await boot(new FakeHarness({ smallModel: false }));
    await say("Hello.");
    const id = spinOff({ instruction: "Only the test." });
    await vi.waitFor(() => expect(thread(id).brief).toBe("Goal: Fix the flake. Only the test."));
  });

  it("makes one node per request, and writes a brief that a restart cut off", async () => {
    await say("Hello.");
    const oneShot = vi.spyOn(fx.fake, "oneShot");
    oneShot.mockImplementationOnce(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () =>
            resolve({ ok: false, error: { reason: "aborted" } }),
          );
        }),
    );
    const id = spinOff({ instruction: "Only the test." });
    await vi.waitFor(() => expect(oneShot).toHaveBeenCalledOnce());
    closing.abort();
    wire();
    expect(spinOff()).toBe(id);
    expect(thread(id).brief).toBeNull();
    oneShot.mockResolvedValue({ ok: true, value: "The brief." });
    quests.start();
    await briefOf(id, "The brief.");
    expect(oneShot.mock.lastCall?.[0].input).toContain("Instruction: Only the test.");
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);
  });

  it("holds up neither its parent nor the wave, and starts only when the user starts it", async () => {
    const parent = fx.records.createThread({
      id: "parent",
      treeId: fx.headId,
      parentId: fx.headId,
      kind: "fork",
      title: "Parent",
      mode: "discuss",
      role: "discuss",
      lifecycle: "active",
    });
    fx.records.updateThread({
      id: parent.id,
      patch: { lastTurn: { by: "user", state: { kind: "completed", endedAt: 1 } } },
    });
    const parentState = () => ({
      complete: checkComplete({ records: fx.records, outbox: fx.nodes.outbox }, parent.id).kind,
      turn: turnResult(
        thread(parent.id),
        () => openBelow(fx.records, thread(parent.id)).length > 0,
      ),
    });
    const before = parentState();
    expect(before).toEqual({ complete: "ok", turn: { kind: "finished" } });

    const ids = Array.from({ length: DEFAULT_BUILD_CAP }, (_, n) =>
      spinOff({ requestId: `q${n}` }, parent.id),
    );
    for (const id of ids) await briefOf(id, "Goal: Fix the flake.");
    fx.nodes.scheduler.kick(fx.headId);
    expect(ids.map((id) => thread(id).lifecycle)).toEqual(ids.map(() => "draft"));
    expect(parentState()).toEqual(before);

    for (const id of ids) fx.records.updateThread({ id, patch: { lifecycle: "active" } });
    expect(parentState()).toEqual(before);
    fx.records.createThread({
      id: "child",
      treeId: fx.headId,
      parentId: fx.headId,
      kind: "fork",
      title: "Child",
      mode: "discuss",
      brief: "Do it.",
      lifecycle: "draft",
    });
    fx.nodes.scheduler.kick(fx.headId);
    expect(thread("child").lifecycle).toBe("active");
  });
});
