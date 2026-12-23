/** `createTreeHandler` with a build head: the head's session runs in its worktree. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RequestIdSchema } from "@pi-canopy/shared/route";
import { pino } from "pino";
import { createRequestReplays } from "../../create/request-replays";
import { createTreeHandler } from "../../create/create-tree";
import { resolveRepo } from "../../create/resolve-repo";
import { createReadModel } from "../../read-model/read-model";
import { createNodeRuntime } from "../../sessions/node-runtime";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createWorktreeFixture, type WorktreeFixture } from "./worktree-testing";

let fx: WorktreeFixture;
beforeEach(async () => {
  fx = await createWorktreeFixture();
});
afterEach(() => fx.close());

async function handler(headMode: "discuss" | "build") {
  const fake = new FakeHarness();
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth("pi");
  return {
    fake,
    createTree: createTreeHandler({
      nameThread: () => {},
      records: fx.records,
      readModel: createReadModel({ records: fx.records, registry }),
      replays: createRequestReplays({ store: fx.store }),
      resolveRepo,
      harness: "pi",
      sessions: createNodeRuntime({
        store: fx.store,
        records: fx.records,
        registry,
        worktrees: fx.worktrees,
        dataDir: fx.dataDir,
        log: pino({ level: "silent" }),
      }).sessions,
      headMode,
    }),
  };
}

describe("createTreeHandler worktrees", () => {
  it("runs a build head's session in its worktree", async () => {
    const { fake, createTree } = await handler("build");
    const { tree } = await createTree({
      requestId: RequestIdSchema.parse("r1"),
      repoPath: fx.repo.path,
      title: "Edit",
    });
    const record = fx.worktreeRecords.get({ threadId: tree.id, kind: "build" });
    expect(record?.path).toBeDefined();
    expect(fx.records.getThread(tree.id)?.worktreePath).toBe(record?.path);
    expect([...fake.store.sessions.values()].map((session) => session.cwd)).toEqual([record?.path]);
  });

  it("keeps a Discuss head in the repo and makes no worktree", async () => {
    const { fake, createTree } = await handler("discuss");
    const { tree } = await createTree({
      requestId: RequestIdSchema.parse("r2"),
      repoPath: fx.repo.path,
      title: "Talk",
    });
    expect(fx.worktreeRecords.list({ treeId: tree.id })).toEqual([]);
    expect([...fake.store.sessions.values()].map((session) => session.cwd)).toEqual([fx.repo.path]);
  });
});
