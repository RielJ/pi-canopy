/** A build node on a real pi host: what its guard refuses, and what waits for the user's card. */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { pino } from "pino";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  disposePiFixtures,
  piContractFixture,
} from "@/features/harness/pi/__tests__/pi-contract-fixture";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "@/features/trees/worktrees/__tests__/worktree-testing";
import { createNodeRuntime, type NodeRuntime } from "@/features/trees/sessions/node-runtime";

/** Each test starts a real host process. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

let fx: WorktreeFixture;
let nodes: NodeRuntime;
let pi: ReturnType<typeof piContractFixture>;

beforeEach(async () => {
  fx = await createWorktreeFixture();
  pi = piContractFixture({ realTools: true, homeInTemp: true });
  nodes = createNodeRuntime({
    store: fx.store,
    records: fx.records,
    registry: createHarnessRegistry([{ harness: pi.harness }]),
    worktrees: fx.worktrees,
    dataDir: fx.dataDir,
    log: pino({ level: "silent" }),
  });
});
afterEach(async () => {
  await nodes.stop();
  await fx.close();
});

const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000 });

/** Sends the head a message that makes it do one call. */
async function call(name: string, args: Record<string, string>): Promise<void> {
  pi.script([
    {
      steps: [{ kind: "toolCall", name, toolKind: "other", paths: [], args, output: "" }],
      usage: null,
    },
  ]);
  fx.records.batch(() => nodes.outbox.post({ key: "go", threadId: fx.headId, text: "Go." }));
  await nodes.outbox.flush(fx.headId);
}

/** The head's finished call, once its turn is over. */
const finished = () =>
  eventually(async () => {
    const session = await nodes.sessions.ensureSession(fx.headId);
    if (!session.ok) throw new Error(session.error.message);
    const { harness, sessionId } = session.value;
    expect(await harness.activity({ sessionId })).toMatchObject({ value: { kind: "idle" } });
    const read = await harness.transcript({ sessionId });
    if (!read.ok) throw new Error(read.error.kind);
    const done = read.value
      .flatMap((entry) => (entry.kind === "assistant" ? entry.parts : []))
      .find((part) => part.type === "toolCall");
    if (done === undefined) throw new Error("no call yet");
    return done;
  });

it.each([true, false])("a write outside the worktree waits for its card: %s", async (approve) => {
  await call("write", { path: "../outside.txt", content: "hi" });
  const card = await eventually(() => {
    const [open] = nodes.waits.cardsOf(fx.headId);
    if (open?.kind !== "approval") throw new Error("no card yet");
    return open;
  });
  const outside = join(dirname(fx.records.getThread(fx.headId)?.worktreePath ?? ""), "outside.txt");
  expect(card).toMatchObject({ tool: "write", reason: expect.stringContaining("outside.txt") });
  expect(existsSync(outside)).toBe(false);

  const answer = { kind: "approval", approve } as const;
  expect(await nodes.answers.answer({ cardId: card.id, answer })).toMatchObject({
    delivery: "now",
  });
  expect(await finished()).toMatchObject({ status: approve ? "done" : "error" });
  expect(existsSync(outside)).toBe(approve);
});

it("refuses `git push` without a card", async () => {
  await call("bash", { command: "git push origin HEAD" });
  expect(await finished()).toMatchObject({
    status: "error",
    error: expect.stringContaining("Pushing is not allowed"),
  });
  expect(nodes.waits.cardsOf(fx.headId)).toEqual([]);
});
