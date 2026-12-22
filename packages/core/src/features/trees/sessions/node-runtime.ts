/**
 * Node sessions, the tools they hand out and the children they start, wired over the trees
 * feature's records.
 */
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import { createEditTools } from "../children/edit-tools";
import { createListNodesTool } from "../children/list-nodes";
import { createProposeChildrenTool } from "../children/propose-children";
import { createReportTool } from "../children/report";
import { type ChildScheduler, createChildScheduler } from "../children/scheduler";
import type { ThreadRecords } from "../records/thread-records";
import { createToolCalls } from "../tools/tool-calls";
import { type NodeToolSet, toolNamesFor } from "../tools/tool-list";
import type { Worktrees } from "../worktrees/worktrees";
import { createNodeOutbox, type NodeOutbox } from "./node-outbox";
import { createNodeSessions, type NodeSessions } from "./node-sessions";

export interface NodeRuntime {
  readonly sessions: NodeSessions;
  /** Canopy's own messages to nodes. */
  readonly outbox: NodeOutbox;
  readonly scheduler: ChildScheduler;
  /** Picks up what a stopped server left behind. Does not wait for it. */
  start(): void;
  stop(): Promise<void>;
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
  const calls = createToolCalls({ store, records, log, now });
  const sessions = createNodeSessions({
    records,
    registry,
    worktrees,
    toolsFor: ({ threadId, ...node }) =>
      toolNamesFor(node).map((name) => calls.bind({ tool: tools[name], threadId })),
    onEvent(threadId, event) {
      if (event.type === "turnEnded" || event.type === "backgroundIdle") {
        scheduler.wentQuiet(threadId);
      }
    },
  });
  const outbox = createNodeOutbox({ store, records, sessions, log, now });
  const scheduler = createChildScheduler({ records, outbox, sessions, log });
  const tools: NodeToolSet = {
    list_nodes: createListNodesTool({ records }),
    propose_children: createProposeChildrenTool({ records, scheduler }),
    ...createEditTools({ records, outbox, scheduler, sessions }),
    report: createReportTool({ records, outbox, scheduler, now }),
  };
  return {
    sessions,
    outbox,
    scheduler,
    start: () => scheduler.start(),
    async stop() {
      await Promise.all([scheduler.stop(), outbox.stop()]);
      sessions.stop();
    },
  };
}
