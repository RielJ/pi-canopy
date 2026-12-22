/** Node sessions and the tools they hand out, wired over the trees feature's records. */
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import { createListNodesTool } from "../children/list-nodes";
import type { ThreadRecords } from "../records/thread-records";
import { createToolCalls } from "../tools/tool-calls";
import { type NodeToolSet, toolNamesFor } from "../tools/tool-list";
import type { Worktrees } from "../worktrees/worktrees";
import { createNodeSessions, type NodeSessions } from "./node-sessions";

export interface NodeRuntime {
  readonly sessions: NodeSessions;
  stop(): void;
}

export function createNodeRuntime({
  store,
  records,
  registry,
  worktrees,
  log,
  now = Date.now,
}: {
  store: Store;
  /** The server's one `ThreadRecords`. */
  records: ThreadRecords;
  registry: HarnessRegistry;
  worktrees: Pick<Worktrees, "ensure">;
  log: Logger;
  now?: () => number;
}): NodeRuntime {
  const tools: NodeToolSet = {
    list_nodes: createListNodesTool({ records }),
  };
  const calls = createToolCalls({ store, records, log, now });
  const sessions = createNodeSessions({
    records,
    registry,
    worktrees,
    toolsFor: ({ threadId, ...node }) =>
      toolNamesFor(node).map((name) => calls.bind({ tool: tools[name], threadId })),
  });
  return { sessions, stop: () => sessions.stop() };
}
