/** Branches the user adds with a brief of their own, on the fake harness, over a real git repo. */
import {
  type AddBranchRequest,
  AddBranchRequestSchema,
} from "@pi-canopy/shared/threads/thread-requests";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import { createRequestReplays } from "../../create/request-replays";
import type { ThreadRecord } from "../../records/thread-records";
import {
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import type { NodeRuntime } from "../../sessions/node-runtime";
import { createAddBranch } from "../add-branch";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
  fx.fake.script(Array.from({ length: DEFAULT_BUILD_CAP + 2 }, () => HELD));
});
afterEach(() => fx.close());

function add(title: string, more: Partial<AddBranchRequest> = {}, on: NodeRuntime = fx.nodes) {
  const addBranch = createAddBranch({
    records: fx.records,
    replays: createRequestReplays({ store: fx.store }),
    scheduler: on.scheduler,
  });
  return addBranch({
    threadId: fx.headId,
    body: AddBranchRequestSchema.parse({
      requestId: `add-${title}`,
      title,
      brief: `Do ${title}.`,
      mode: "discuss",
      ...more,
    }),
  }).threadId;
}

function thread(id: string): ThreadRecord {
  const found = fx.records.getThread(id);
  if (found === undefined) throw new Error(`no thread ${id}`);
  return found;
}

describe("add a branch", () => {
  it("starts with the user's brief: discuss in its parent's folder, build in its own", async () => {
    const talk = add("talk");
    const code = add("code", { mode: "build" });
    // Longer than the default 1 s: the worktree alone can take that long on a busy machine.
    await vi.waitFor(
      () => {
        expect(messagesTo(fx, talk)).toEqual(["Do talk."]);
        expect(messagesTo(fx, code)).toEqual(["Do code."]);
      },
      { timeout: 4000 },
    );
    expect(thread(talk)).toMatchObject({
      parentId: fx.headId,
      role: "discuss",
      lifecycle: "active",
      worktreePath: null,
    });
    expect(thread(code)).toMatchObject({ role: "build", mode: "build" });
    const { worktreePath, sessionId } = thread(code);
    expect(worktreePath).not.toBeNull();
    expect(worktreePath).not.toBe(thread(fx.headId).worktreePath);
    if (sessionId === null) throw new Error("code has no session");
    expect(fx.fake.store.sessions.get(sessionId)?.cwd).toBe(worktreePath);
  });

  it("makes one node per request, also after a restart", async () => {
    const id = add("one");
    expect(add("one")).toBe(id);
    const { nodes } = await fx.restart();
    expect(add("one", {}, nodes)).toBe(id);
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);
  });

  it("starts a branch once what it depends on is done, and no more than the wave holds", () => {
    const first = add("first");
    const after = add("after", { dependsOn: [first] });
    for (let n = 1; n < DEFAULT_BUILD_CAP; n += 1) add(`n${n}`);
    const over = add("over");
    expect(thread(after).lifecycle).toBe("draft");
    expect(thread(over).lifecycle).toBe("draft");
    fx.records.updateThread({ id: first, patch: { lifecycle: "completed" } });
    fx.nodes.scheduler.kick(fx.headId);
    expect(thread(after).lifecycle).toBe("active");
    expect(thread(over).lifecycle).toBe("draft");
  });

  it("refuses an unknown dependency, one that leaves it stuck, and a parent that is done", () => {
    add("first");
    expect(() => add("a", { dependsOn: ["t-none"] })).toThrow("no node t-none");
    expect(() => add("b", { dependsOn: [fx.headId] })).toThrow("for each other for ever");
    fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "completed" } });
    expect(() => add("c")).toThrow("This node is done");
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);
  });
});
