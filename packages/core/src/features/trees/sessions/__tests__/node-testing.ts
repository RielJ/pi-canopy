/** The worktree fixture's store, repo and tree, with node sessions on the fake harness. */
import type { JsonObject } from "@pi-canopy/shared/json";
import type { CheckCommands, WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import { type Logger, pino } from "pino";
import { type MockInstance, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { CanopyTool } from "@/features/harness/port/harness";
import { createHarnessRegistry, type HarnessRegistry } from "@/features/harness/registry/registry";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "../../worktrees/__tests__/worktree-testing";
import type { AllowedReads } from "../../cards/harness-cards";
import type { SkillsAt } from "../../children/child-settings";
import type { TakeSlot } from "../../landing/landing-checks";
import { createNodeRuntime, type NodeRuntime } from "../node-runtime";

export type NodeFixture = WorktreeFixture & {
  readonly fake: FakeHarness;
  readonly started: MockInstance<FakeHarness["start"]>;
  readonly attached: MockInstance<FakeHarness["attach"]>;
  readonly nodes: NodeRuntime;
  readonly registry: HarnessRegistry;
  /** The runtimes' logger; it prints nothing. */
  readonly log: Logger;
  /** A second runtime over the same store and harness sessions, as after a server restart. */
  restart(): Promise<Pick<NodeFixture, "fake" | "started" | "attached" | "nodes" | "registry">>;
};

export async function createNodeFixture(
  harness = new FakeHarness(),
  {
    headMode,
    skillsAt,
    limitOf,
    allowedReads,
    checksOf,
    takeSlot,
    checkLimitMs,
    setupOf,
    asksSplits = false,
  }: {
    headMode?: "discuss" | "build";
    skillsAt?: SkillsAt;
    /** Absent: the default build limit. */
    limitOf?: () => number;
    /** Absent: every read outside a worktree asks. */
    allowedReads?: AllowedReads;
    /** Absent: the project has no saved checks. */
    checksOf?: () => CheckCommands;
    takeSlot?: TakeSlot;
    checkLimitMs?: number;
    /** Absent: a new worktree gets nothing but its checkout. */
    setupOf?: () => WorktreeSetup;
    /** The head's splits wait for the user, as in the app. Off: `propose_children` adds at once. */
    asksSplits?: boolean;
  } = {},
): Promise<NodeFixture> {
  const fx = await createWorktreeFixture({ headMode, setupOf });
  if (!asksSplits) fx.records.updateTree({ id: fx.headId, patch: { splitsUnasked: true } });
  const runtimes: NodeRuntime[] = [];
  const log = pino({ level: "silent" });
  const boot = async (fake: FakeHarness) => {
    const registry = createHarnessRegistry([{ harness: fake }]);
    await registry.checkHealth("pi");
    const nodes = createNodeRuntime({
      store: fx.store,
      records: fx.records,
      registry,
      worktrees: fx.worktrees,
      dataDir: fx.dataDir,
      log,
      now: () => fx.clock.now,
      skillsAt,
      limitOf,
      allowedReads,
      checksOf,
      takeSlot,
      checkLimitMs,
    });
    runtimes.push(nodes);
    return {
      fake,
      nodes,
      registry,
      started: vi.spyOn(fake, "start"),
      attached: vi.spyOn(fake, "attach"),
    };
  };
  const first = await boot(harness);
  return {
    ...fx,
    ...first,
    log,
    restart: () => boot(new FakeHarness({ store: first.fake.store })),
    close: async () => {
      for (const nodes of runtimes) await nodes.stop();
      await fx.close();
    },
  };
}

/** Calls one of the node's canopy tools as its harness would. Starts its session when needed. */
export async function callTool(
  fx: Pick<NodeFixture, "nodes" | "started" | "attached">,
  args: { threadId: string; name: string; callId: string; input: JsonObject },
) {
  const session = await fx.nodes.sessions.ensureSession(args.threadId);
  if (!session.ok) throw new Error(session.error.message);
  const tools = fx.attached.mock.calls.findLast(
    ([request]) => request.sessionId === session.value.sessionId,
  )?.[0].tools;
  const startedTools = await Promise.all(
    fx.started.mock.results.map(async (result, index) => {
      const started = result.type === "return" ? await result.value : undefined;
      return started?.ok === true && started.value === session.value.sessionId
        ? fx.started.mock.calls[index]?.[0].tools
        : undefined;
    }),
  );
  const tool = (tools ?? startedTools.find((each) => each !== undefined))?.find(
    (each) => each.name === args.name,
  );
  if (tool === undefined) throw new Error(`${args.threadId} has no tool ${args.name}`);
  return tool.execute({
    callId: args.callId,
    input: args.input,
    signal: new AbortController().signal,
  });
}

/** The texts of the user messages the node's session holds. */
export function messagesTo(fx: Pick<NodeFixture, "fake" | "records">, threadId: string): string[] {
  const sessionId = fx.records.getThread(threadId)?.sessionId;
  if (sessionId === null || sessionId === undefined) return [];
  return (fx.fake.store.sessions.get(sessionId)?.entries ?? []).flatMap((entry) =>
    entry.kind === "user"
      ? entry.parts.flatMap((part) => (part.type === "text" ? part.markdown : []))
      : [],
  );
}

export const toolNames = (tools: readonly CanopyTool[] | undefined): string[] =>
  (tools ?? []).map((tool) => tool.name);
