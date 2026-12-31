/** Two drops in one line, the lower node first: what still waited must not start early (D2). */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AfterDrop } from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore, type Store } from "@/features/store/store";
import {
  createThreadRecords,
  type NewThread,
  type ThreadRecord,
  type ThreadRecords,
} from "../../records/thread-records";
import { markDropped } from "../mark-dropped";
import { byThreadId, stuckLoops } from "../paused";

let dir: string;
let store: Store;
let records: ThreadRecords;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-drops-"));
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  records = createThreadRecords({ store });
  records.createTree({
    tree: {
      harness: "pi",
      projectId: null,
      repo: { path: "/repo", baseBranch: "main", baseSha: "abc1234def" },
      title: "Root",
    },
    head: { id: "head", title: "Root", mode: "discuss" },
  });
  // `low` comes after `mid`, `mid` after `top`, and `top` waits for `work`, which runs.
  add("work", { lifecycle: "active" });
  add("top", { dependsOn: ["work"], needs: { work: "its part" } });
  add("mid", { afterId: "top", dependsOn: ["top"] });
  add("low", { afterId: "mid", dependsOn: ["mid"] });
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function add(id: string, more: Partial<NewThread>) {
  records.createThread({
    id,
    treeId: "head",
    parentId: "head",
    title: id,
    kind: "fork",
    mode: "discuss",
    lifecycle: "draft",
    ...more,
  });
}

function node(id: string): ThreadRecord {
  const found = records.getThread(id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
}

const drop = (id: string, after: AfterDrop) =>
  records.batch(() => markDropped(records, { target: node(id), within: [node(id)], after }));

const remove = (id: string) =>
  records.batch(() => {
    markDropped(records, { target: node(id), within: [node(id)], isDeleted: true });
    records.deleteThreads({ treeId: "head", ids: [id] });
  });

describe("dropping mid, then top", () => {
  it.each<[AfterDrop, AfterDrop]>([
    ["stay", "stay"],
    ["stay", "up"],
    ["stay", "drop"],
    ["up", "stay"],
    ["up", "up"],
  ])("keeps low waiting for the work top waited for: %s, then %s", (first, second) => {
    drop("mid", first);
    drop("top", second);
    expect(node("low").lifecycle).toBe("draft");
    expect(node("low").dependsOn).toContain("work");
  });

  it("does not give low that wait when its lead took out the wait on top in between", () => {
    drop("mid", "stay");
    expect(node("low").dependsOn).toContain("top");
    records.updateThread({ id: "low", patch: { dependsOn: ["mid"] } });
    drop("top", "stay");
    expect(node("low").dependsOn).not.toContain("work");
  });

  it("keeps low waiting when mid is dropped, then top deleted", () => {
    drop("mid", "stay");
    remove("top");
    expect(node("low").dependsOn).toContain("work");
  });

  it("keeps low waiting when mid is deleted, then top", () => {
    remove("mid");
    remove("top");
    expect(node("low").dependsOn).toContain("work");
  });
});

describe("when the node behind a removed one waits to be handed one thing by the same node", () => {
  const waitOnce = { dependsOn: ["after", "work"], needs: { work: "a name" } };
  beforeEach(() => {
    add("after", { dependsOn: ["work"], needs: { work: "the code" } });
    add("last", { afterId: "after", dependsOn: ["after"] });
    records.updateThread({ id: "last", patch: { ...waitOnce, waitKinds: { work: "one" } } });
    records.setHandOver({ id: "last", from: "work", state: "handed_over", text: "It is x." });
  });

  it.each<[string, () => void]>([
    ["stay", () => drop("after", "stay")],
    ["up", () => drop("after", "up")],
    ["delete", () => remove("after")],
  ])("takes over the wait for all of it, and keeps what it was handed: %s", (_name, run) => {
    run();
    expect(node("last").dependsOn).toContain("work");
    expect(node("last").handOvers).toEqual({});
    expect(records.handedOverTo("last")).toEqual([{ from: "work", text: "It is x." }]);
  });
});

it("makes no nodes wait for each other for ever when a node between them is deleted", () => {
  add("lead", { mode: "build", lifecycle: "active" });
  add("between", { afterId: "lead", startedEarly: true });
  add("behind", { afterId: "between", dependsOn: ["between"] });
  records.updateThread({
    id: "behind",
    patch: {
      dependsOn: ["between", "lead"],
      needs: { lead: "a name" },
      waitKinds: { lead: "one" },
    },
  });
  add("inside", { parentId: "lead", dependsOn: ["behind"] });
  remove("between");
  expect(node("behind").handOvers).toEqual({ lead: "open" });
  expect(stuckLoops(byThreadId(records.listThreads({ treeId: "head" })))).toEqual([]);
});

it("passes waits along nodes that one drop takes together", () => {
  records.batch(() =>
    markDropped(records, { target: node("top"), within: [node("top"), node("mid")] }),
  );
  expect(node("low").dependsOn).toContain("work");
});
