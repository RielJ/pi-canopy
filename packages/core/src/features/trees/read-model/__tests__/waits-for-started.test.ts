/** A session waits while the sessions it started are open, over real records in a temp store. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { needsYouCounts } from "@/features/projects/needs-you-topic";
import { openStore, type Store } from "@/features/store/store";
import type { NodeWait, NodeWaits } from "../../cards/node-waits";
import type { LastTurn } from "../../records/last-turn";
import { createThreadRecords, type ThreadRecords } from "../../records/thread-records";
import { createReadModel } from "../read-model";

const REPO = { path: "/repo", baseBranch: "main", baseSha: "abc1234def" };
const FINISHED: LastTurn = { by: "user", state: { kind: "completed", endedAt: 1 } };
const YOUR_TURN = { kind: "needs_you", cause: "turn_finished" };

let dir: string;
let store: Store;
let records: ThreadRecords;
let merged: Set<string>;
let mergedAt: Map<string, number>;
let wait: NodeWait | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-waits-for-started-"));
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  records = createThreadRecords({ store });
  merged = new Set();
  mergedAt = new Map();
  wait = undefined;
  session("starter");
  records.updateThread({ id: "starter", patch: { lastTurn: FINISHED } });
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function session(id: string, driverId: string | null = null) {
  records.createTree({
    tree: { harness: "pi", projectId: "p", repo: REPO, title: id, driverId },
    head: { id, title: id, mode: "discuss" },
  });
}
/** Built anew on each read, as after a restart: only the records decide. */
function model() {
  const waits: Pick<NodeWaits, "waitOf" | "cardsOf" | "badgesOf"> = {
    waitOf: (id) => (id === "starter" ? wait : undefined),
    cardsOf: () => [],
    badgesOf: () => ({}) as ReturnType<NodeWaits["badgesOf"]>,
  };
  return createReadModel({
    records: createThreadRecords({ store }),
    registry: createHarnessRegistry([{ harness: new FakeHarness() }]),
    waits: waits as NodeWaits,
    mergedAt: (id) => mergedAt.get(id),
    featureMerge: async (tree) => ({
      branch: tree.id,
      base: "main",
      mergeState: merged.has(tree.id) ? "merged" : "none",
    }),
  });
}
const status = async () => (await model().chat("starter"))?.status;
const close = (id: string, outcome: "done" | "abandoned") =>
  records.updateTree({ id, patch: { closed: { outcome, reason: null, at: 1 } } });

it("waits while a started session is open, and is the user's turn after the last one", async () => {
  expect(await status()).toEqual(YOUR_TURN);
  session("a", "starter");
  session("b", "starter");
  expect(await status()).toEqual({ kind: "waiting", settled: 0, total: 2 });
  merged.add("a");
  expect(await status()).toEqual({ kind: "waiting", settled: 1, total: 2 });
  close("b", "done");
  expect(await status()).toEqual(YOUR_TURN);
  records.updateTree({ id: "b", patch: { closed: null } });
  expect(await status()).toEqual({ kind: "waiting", settled: 1, total: 2 });
});

it("counts the sessions its strip shows: no abandoned and no archived ones", async () => {
  for (const id of ["a", "b", "c"]) session(id, "starter");
  close("a", "abandoned");
  records.updateThread({ id: "b", patch: { archived: true } });
  expect(await status()).toEqual({ kind: "waiting", settled: 0, total: 1 });
  expect((await model().header("starter"))?.started?.sessions).toHaveLength(1);
  close("c", "abandoned");
  expect(await status()).toEqual(YOUR_TURN);
});

it("waits too when only canopy's message started its last turn", async () => {
  session("a", "starter");
  records.updateThread({ id: "starter", patch: { lastTurn: { ...FINISHED, by: "node" } } });
  expect(await status()).toEqual({ kind: "waiting", settled: 0, total: 1 });
});

it("shows what the user must act on before the wait", async () => {
  session("a", "starter");
  wait = { kind: "user", cause: "ask_user" } as unknown as NodeWait;
  expect(await status()).toEqual({ kind: "needs_you", cause: "ask_user" });
  wait = undefined;
  const failed: LastTurn = { by: "user", state: { kind: "failed", message: "No model" } };
  records.updateThread({ id: "starter", patch: { lastTurn: failed } });
  expect(await status()).toEqual({ kind: "failed", reason: "No model" });
  records.updateThread({
    id: "starter",
    patch: { lastTurn: { ...FINISHED, by: "node" }, pendingCompletion: "All in." },
  });
  expect(await status()).toEqual(YOUR_TURN);
});

it("is not the user's turn once merged, until it replies after the merge", async () => {
  mergedAt.set("starter", 5);
  expect(await status()).toEqual({ kind: "idle" });
  const later: LastTurn = { by: "user", state: { kind: "completed", endedAt: 6 } };
  records.updateThread({ id: "starter", patch: { lastTurn: later } });
  expect(await status()).toEqual(YOUR_TURN);
});

it("leaves Your turn and the project's count while it waits", async () => {
  const count = async () => (await needsYouCounts({ records, readModel: model() })).get("p") ?? 0;
  expect(await count()).toBe(1);
  session("a", "starter");
  expect(await count()).toBe(0);
  expect(await model().nextRows({ projectId: "p" })).toEqual([]);
  close("a", "done");
  expect(await count()).toBe(1);
});
