/**
 * Runs a pi node's `canopy.tool` calls exactly once (option1-rewrite.md, `tool_results`). A host
 * that reconnects, or a session that replays after a crash, can send the same `toolCallId` again;
 * the router answers it from the log instead of running the tool twice.
 *
 * - A call runs inside one store transaction, and its result is logged in that transaction. A crash
 *   before the commit leaves neither effects nor a result, so the replay runs it fresh. A throw
 *   leaves nothing and propagates.
 * - An `unsafe` tool can have effects outside the store (aborting a node, touching files). The log
 *   marks it started before it runs; a replay that finds the mark without a result returns an error
 *   instead of repeating those effects.
 * - A tool the node's role does not have is an error result and runs nothing.
 * - A tool with an `approval` request waits for the user's answer (`approve`) before its
 *   transaction; a refusal is an error result and is not logged, so a retry asks again.
 */
import type { ApprovalRequest } from "@pi-canopy/shared/threads/approval";
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import type { NodeRecord, TreeStore, TreeTx } from "@/features/engine/ports/tree-store";
import {
  type CanopyTool,
  type CanopyToolCall,
  type CanopyToolResult,
  toolError,
} from "./canopy-tool";

export type LoggedCall =
  | { readonly state: "started" }
  | { readonly state: "done"; readonly result: CanopyToolResult };

/** Where the router keeps calls; the pi engine's is the `tool_results` table. */
export interface ToolCallLog {
  lookup(call: CanopyToolCall): Promise<LoggedCall | undefined>;
  /** Commits a started mark on its own, before an unsafe tool runs. */
  start(call: CanopyToolCall, name: string): Promise<void>;
  /** Drops a started mark; for a call whose transaction rolled back. */
  forget(call: CanopyToolCall): Promise<void>;
  /** `TreeStore.transact` that also logs the body's result as the call's, in the same commit. */
  transactCall(
    call: CanopyToolCall,
    name: string,
    write: (tx: TreeTx) => Promise<CanopyToolResult>,
  ): Promise<CanopyToolResult>;
}

export type ApprovalReply =
  | { readonly approved: true }
  | { readonly approved: false; readonly blockReason: string };

export const NO_APPROVALS_TEXT =
  "This call needs the user's approval, and no one can give it here.";

export const INTERRUPTED_TEXT =
  "This tool call was interrupted before it finished and is not run again, because running it twice could repeat its effect. Check its effect, then call it again with a new call if needed.";

/** A store whose reads and writes all go through `tx`, so a tool's transactions join the call's. */
function joined(tx: TreeTx): TreeStore {
  return {
    node: (id) => tx.node(id),
    members: (treeId) => tx.members(treeId),
    heads: (projectId) => tx.heads(projectId),
    read: (kind, key) => tx.read(kind, key),
    list: (kind, scope) => tx.list(kind, scope),
    transact: (write) => write(tx),
  };
}

export class ToolRouter {
  constructor(
    private readonly deps: {
      readonly store: TreeStore;
      readonly engine: NodeEngine;
      readonly log: ToolCallLog;
      /** The tools a node may call, from its role. */
      readonly toolsFor: (node: NodeRecord) => readonly CanopyTool[];
      /** Asks the user; without it, a call that needs approval is refused. */
      readonly approve?: (input: {
        readonly nodeId: string;
        readonly request: ApprovalRequest;
      }) => Promise<ApprovalReply>;
    },
  ) {}

  async call({
    name,
    rawArgs,
    call,
  }: {
    readonly name: string;
    readonly rawArgs: unknown;
    readonly call: CanopyToolCall;
  }): Promise<CanopyToolResult> {
    const { store, engine, log, toolsFor } = this.deps;
    const node = await store.node(call.nodeId);
    if (node === undefined) return toolError(`Node ${call.nodeId} does not exist.`);
    const tool = toolsFor(node).find((candidate) => candidate.name === name);
    if (tool === undefined) {
      return toolError(`Tool ${name} is not available to a ${node.role} node.`);
    }

    const logged = await log.lookup(call);
    if (logged?.state === "done") return logged.result;
    if (logged?.state === "started") return toolError(INTERRUPTED_TEXT);

    let approved = false;
    const request = await tool.approval?.(rawArgs, call, { store, engine });
    if (request !== undefined) {
      const reply = await this.deps.approve?.({ nodeId: call.nodeId, request });
      if (reply === undefined) return toolError(NO_APPROVALS_TEXT);
      if (!reply.approved) return toolError(reply.blockReason);
      approved = true;
    }
    const run = approved ? { ...call, approved } : call;

    if (tool.replay === "unsafe") await log.start(call, name);
    try {
      return await log.transactCall(call, name, (tx) =>
        tool.run(rawArgs, run, { store: joined(tx), engine }),
      );
    } catch (error) {
      if (tool.replay === "unsafe") await log.forget(call);
      throw error;
    }
  }
}
