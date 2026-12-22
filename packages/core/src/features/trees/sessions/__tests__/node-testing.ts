/** The worktree fixture's store, repo and tree, with node sessions on the fake harness. */
import { pino } from "pino";
import { type MockInstance, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { CanopyTool } from "@/features/harness/port/harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "../../worktrees/__tests__/worktree-testing";
import { createNodeRuntime, type NodeRuntime } from "../node-runtime";

export type NodeFixture = WorktreeFixture & {
  readonly fake: FakeHarness;
  readonly started: MockInstance<FakeHarness["start"]>;
  readonly attached: MockInstance<FakeHarness["attach"]>;
  readonly nodes: NodeRuntime;
  /** A second runtime over the same store and harness sessions, as after a server restart. */
  restart(): Promise<Pick<NodeFixture, "fake" | "started" | "attached" | "nodes">>;
};

export async function createNodeFixture(): Promise<NodeFixture> {
  const fx = await createWorktreeFixture();
  const runtimes: NodeRuntime[] = [];
  const boot = async (fake: FakeHarness) => {
    const registry = createHarnessRegistry([{ harness: fake }]);
    await registry.checkHealth("pi");
    const nodes = createNodeRuntime({
      store: fx.store,
      records: fx.records,
      registry,
      worktrees: fx.worktrees,
      log: pino({ level: "silent" }),
      now: () => fx.clock.now,
    });
    runtimes.push(nodes);
    return {
      fake,
      nodes,
      started: vi.spyOn(fake, "start"),
      attached: vi.spyOn(fake, "attach"),
    };
  };
  const first = await boot(new FakeHarness());
  return {
    ...fx,
    ...first,
    restart: () => boot(new FakeHarness({ store: first.fake.store })),
    close: async () => {
      for (const nodes of runtimes) nodes.stop();
      await fx.close();
    },
  };
}

export const toolNames = (tools: readonly CanopyTool[] | undefined): string[] =>
  (tools ?? []).map((tool) => tool.name);
