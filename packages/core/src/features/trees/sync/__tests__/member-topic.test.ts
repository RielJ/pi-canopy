/** A background run's member on the `thread` topic: its rows, then what its run adds to them. */
import {
  type BackgroundMember,
  memberThreadId,
} from "@pi-canopy/shared/background-runs/background-runs";
import { type ServerMessage, ServerMessageSchema } from "@pi-canopy/shared/sync/sync";
import { pino } from "pino";
import { expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { EntryKeySchema } from "@/features/harness/port/ids";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { subscribeMember } from "../member-topic";

const REF = { owner: "terminal:t1", runId: "r1", key: "A" };

const said = (key: string, text: string): TranscriptEntry => ({
  kind: "assistant",
  key: EntryKeySchema.parse(key),
  parts: [{ type: "text", markdown: text }],
});

async function setUp() {
  let entries: readonly TranscriptEntry[] = [said("a1", "Looking")];
  let member: BackgroundMember = {
    key: "A",
    label: "Scout",
    model: "fake/large",
    status: "running",
    followups: 0,
    tokens: null,
    cost: null,
    startedAt: 1,
    updatedAt: 2,
    hasOutput: false,
  };
  const memberTranscript = vi.fn<() => Promise<readonly TranscriptEntry[]>>(async () => entries);
  const messages: ServerMessage[] = [];
  const subscribe = (key: string) =>
    subscribeMember({
      deps: {
        sources: {
          harness: (id) => (id === REF.owner ? "pi" : undefined),
          runs: async () => [
            { runId: "r1", kind: "subagent", task: "Scout", createdAt: 1, members: [member] },
          ],
          memberFile: async () => undefined,
          memberTranscript,
        },
        registry: createHarnessRegistry([{ harness: new FakeHarness() }]),
        log: pino({ level: "silent" }),
        pollMs: 1,
      },
      member: { ...REF, key },
      send: (message) => messages.push(ServerMessageSchema.parse(message)),
    });
  return {
    messages,
    memberTranscript,
    subscribe,
    become(change: Partial<BackgroundMember>, next = entries) {
      entries = next;
      member = { ...member, ...change };
    },
  };
}

it("sends the member's rows, then only what changed, until the peek closes", async () => {
  const t = await setUp();
  const stop = await t.subscribe("A");
  const id = memberThreadId(REF);
  expect(t.messages).toMatchObject([
    {
      type: "thread.snapshot",
      id,
      header: { title: "Scout", status: { kind: "building" } },
      composer: { running: true },
      rows: [{ kind: "assistant", key: "a1", forkable: false }],
    },
  ]);

  t.become({ updatedAt: 3, status: "done" }, [said("a1", "Looking"), said("a2", "Found it")]);
  await vi.waitFor(() => expect(t.messages.at(-1)?.type).toBe("thread.composer"));
  const rows = t.messages.filter((message) => message.type === "thread.rows");
  // `a1` too: it no longer ends the turn.
  expect(rows).toMatchObject([{ upsert: [{ key: "a1" }, { key: "a2" }], remove: [] }]);
  expect(t.messages.at(-2)).toMatchObject({ header: { status: { kind: "idle" } } });

  // Nothing new: the transcript is not read again.
  const reads = t.memberTranscript.mock.calls.length;
  const count = t.messages.length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(t.memberTranscript).toHaveBeenCalledTimes(reads);

  stop();
  t.become({ updatedAt: 9 }, []);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(t.messages).toHaveLength(count);
});

it("fails for a member the run does not have", async () => {
  const t = await setUp();
  await expect(t.subscribe("B")).rejects.toThrow("No member B in run r1");
});
