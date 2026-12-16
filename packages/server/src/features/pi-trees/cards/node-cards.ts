/**
 * Cards for pi nodes (option1-rewrite.md "Cards (D3)", slice 33): the guard's approvals and the
 * extension dialogs of a node's session.
 *
 * - An approval opens a card and holds the call for the node hold (10 min). An answer within the
 *   hold runs or blocks the call in the same run. A grant (`approval-grants.ts`) covers the tree's
 *   later calls of the same tool without a card.
 * - Past the hold the call is blocked with "waiting on card #N; parked", and the node parks: its
 *   session closes once the run ends, so it holds no host slot and no build slot. The card stays.
 * - A late answer queues a prompt with the answer (`resumeText`), which reopens the session. An
 *   approval answered late also lets the same call (tool and target) through once, so the model's
 *   retry does not ask again. A reject or a denial tells the agent and blocks.
 * - A node waiting on a card reads as `waiting` (`NodeRuntime.refresh`), and a parked child frees
 *   its wave slot (`parkChild`) until the answer resumes it.
 */
import type { HostToServer, ParamsOut } from "@pi-canopy/host/protocol/messages";
import type { Card, CardAnswer, CardOwner } from "@pi-canopy/shared/engine/cards";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import {
  APPROVAL_DETAIL_MAX,
  type ApprovalGrant,
  type ApprovalRequest,
  deniedText,
  isGrantableTool,
  type PendingApproval,
} from "@pi-canopy/shared/threads/approval";
import { z } from "zod";
import type { CardRow } from "@/features/engine/cards/card-rows";
import { CardRefusal, type Cards, dialogValue, resumeText } from "@/features/engine/cards/cards";
import type { HostManager } from "@/features/engine/hosts/host-manager";
import type { ApprovalReply } from "@/features/engine/tools/tool-router";
import {
  type ApprovalGrants,
  createApprovalGrants,
} from "@/features/runs/approvals/approval-grants";
import type { PiApprovals } from "@/features/runs/approvals/approval-route";
import type { TreeStore } from "@/features/engine/ports/tree-store";
import { parkChild, unparkChild } from "../children/children";
import type { NodeRuntime } from "../nodes/node-runtime";
import type { TreeRows } from "../tree-rows";

type ApprovalHook = Extract<ParamsOut<typeof HostToServer, "canopy.hook">, { hook: "approval" }>;
type DialogRequest = ParamsOut<typeof HostToServer, "dialog.request">;

export function parkedText(cardId: number): string {
  return (
    `Waiting on approval card #${cardId}; parked. Do not retry this call now: end your turn. ` +
    "You get a message with the user's answer; if they approved, call the tool again with the same arguments."
  );
}

export const ABORTED_TEXT = "Not run: the run was stopped while this call waited for approval.";

const Target = z.union([
  z.object({ command: z.string() }).transform(({ command }) => command),
  z.object({ path: z.string() }).transform(({ path }) => path),
]);

/** What the call acts on, for the card and for matching a retry: a command, a path, or the input. */
export function callDetail(input: unknown): string {
  const target = Target.safeParse(input);
  const text = target.success ? target.data : (JSON.stringify(input) ?? "");
  return text.slice(0, APPROVAL_DETAIL_MAX);
}

export interface NodeCardsOptions {
  readonly cards: Cards;
  readonly rows: Pick<TreeRows, "node" | "nodes" | "tree">;
  /** Child states and the resume prompt. */
  readonly tree: Pick<TreeStore, "transact">;
  /** Read per call: the runtime is built with this class's hooks. */
  readonly nodes: () => Pick<NodeRuntime, "park" | "refresh">;
  readonly hosts: () => Promise<Pick<HostManager, "hostFor">>;
  readonly now?: () => number;
}

export class NodeCards implements Omit<PiApprovals, "owns"> {
  readonly grants: ApprovalGrants;
  /** Calls approved after they parked, by `lateKey`; each lets one retry through. */
  private readonly late = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly options: NodeCardsOptions) {
    this.now = options.now ?? Date.now;
    this.grants = createApprovalGrants({
      thread: (id) => {
        const owner = this.owner(id);
        if (owner === undefined) return undefined;
        const node = options.rows.node(id);
        const tree = node === undefined ? undefined : options.rows.tree(node.treeId);
        return { rootId: owner.treeId, archived: tree?.archived === true };
      },
      now: this.now,
    });
    options.cards.setResumer("node", (row, answer) => this.resume(row, answer));
  }

  /** The node's open cards, oldest first. */
  open(nodeId: string): Card[] {
    return this.options.cards.openFor(nodeId);
  }

  /** The node's open approval cards as thread views carry them; `taskId` is the card id. */
  pendingApprovals(nodeId: string): PendingApproval[] {
    return this.open(nodeId).flatMap((card) =>
      card.prompt.kind === "approval" ? [{ ...card.prompt.request, taskId: card.id }] : [],
    );
  }

  /**
   * The user's answer to an approval card from the thread page. A grant also answers the tree's
   * other cards that wait on the same tool.
   */
  async decide({
    nodeId,
    cardId,
    approve,
    grant,
  }: Parameters<PiApprovals["decide"]>[0]): Promise<"answered" | "not_waiting"> {
    const card = this.open(nodeId).find(
      (each) => each.id === cardId && each.prompt.kind === "approval",
    );
    if (card === undefined || card.prompt.kind !== "approval") return "not_waiting";
    const tool = card.prompt.request.tool;
    const granted = approve && grant !== undefined && isGrantableTool(tool) ? grant : undefined;
    if (!(await this.answerApproval(cardId, approve, granted))) return "not_waiting";
    if (granted === undefined) return "answered";
    for (const member of this.treeMembers(nodeId)) {
      for (const other of this.open(member)) {
        if (other.prompt.kind === "approval" && other.prompt.request.tool === tool) {
          await this.answerApproval(other.id, true, undefined);
        }
      }
    }
    return "answered";
  }

  /** Why the node needs the user, from its oldest open card; undefined when it has none. */
  needsYou(nodeId: string): "approval" | "ask_user" | undefined {
    const [card] = this.open(nodeId);
    if (card === undefined) return undefined;
    return card.prompt.kind === "approval" ? "approval" : "ask_user";
  }

  /** The `approval` hook: a grant, a late approval, or a card held for the node hold. */
  approve(hook: ApprovalHook, signal: AbortSignal): Promise<ApprovalReply> {
    return this.gate(
      hook.sessionKey,
      {
        callId: hook.toolCallId,
        tool: hook.toolName,
        reason: hook.reason,
        detail: callDetail(hook.input),
      },
      signal,
    );
  }

  /**
   * Asks the user about one call of a node: the guard's calls through `approve`, and canopy tools
   * the router asks for. A grant or a late approval answers without a card.
   */
  async gate(
    nodeId: string,
    request: ApprovalRequest,
    signal: AbortSignal,
  ): Promise<ApprovalReply> {
    const owner = this.owner(nodeId);
    if (owner === undefined) return { approved: false, blockReason: `Unknown node ${nodeId}.` };
    if (this.grants.covers({ threadId: nodeId, tool: request.tool })) return { approved: true };
    if (this.late.delete(lateKey(nodeId, request))) return { approved: true };

    const { cards } = this.options;
    const card = cards.open({
      owner,
      sessionKey: nodeId,
      prompt: { kind: "approval", request },
      holdMs: cards.holdMs("node"),
    });
    this.options.nodes().refresh(nodeId);
    const answer = await cards.hold(card.id, signal);
    this.options.nodes().refresh(nodeId);

    if (answer === undefined) {
      if (signal.aborted) return { approved: false, blockReason: ABORTED_TEXT };
      await this.park(nodeId);
      return { approved: false, blockReason: parkedText(card.id) };
    }
    if (answer.kind === "approval" && answer.approve) {
      if (answer.grant !== undefined) {
        this.grants.grant({ threadId: nodeId, tool: request.tool, grant: answer.grant });
      }
      return { approved: true };
    }
    return { approved: false, blockReason: deniedText(request.reason) };
  }

  /** An extension dialog of the node's session, as a card. */
  async dialog(request: DialogRequest, signal: AbortSignal): Promise<{ answer: unknown }> {
    const owner = this.owner(request.sessionKey);
    if (owner === undefined) return { answer: null };
    const nodeId = request.sessionKey;
    const reply = this.options.cards.dialog(owner, request, signal);
    // `dialog` opens its card before its first await.
    this.options.nodes().refresh(nodeId);
    const { answer } = await reply;
    this.options.nodes().refresh(nodeId);
    if (this.open(nodeId).length > 0 && !signal.aborted) await this.park(nodeId);
    return { answer };
  }

  /** Past the hold: close the session after this run and free the child's wave slot. */
  private async park(nodeId: string): Promise<void> {
    this.options.nodes().park(nodeId);
    await this.options.tree.transact((tx) => parkChild(tx, nodeId));
  }

  /** False when the card was answered or withdrawn meanwhile. */
  private async answerApproval(
    cardId: number,
    approve: boolean,
    grant: ApprovalGrant | undefined,
  ): Promise<boolean> {
    try {
      await this.options.cards.answer(cardId, {
        // One id per card: a double click answers once.
        requestId: RequestIdSchema.parse(`approval:${cardId}`),
        answer: { kind: "approval", approve, ...(grant === undefined ? {} : { grant }) },
      });
      return true;
    } catch (error) {
      if (error instanceof CardRefusal) return false;
      throw error;
    }
  }

  private treeMembers(nodeId: string): string[] {
    const node = this.options.rows.node(nodeId);
    return node === undefined ? [] : this.options.rows.nodes(node.treeId).map(({ id }) => id);
  }

  private owner(nodeId: string): Extract<CardOwner, { type: "node" }> | undefined {
    const node = this.options.rows.node(nodeId);
    if (node === undefined) return undefined;
    const head = this.options.rows.nodes(node.treeId).find((member) => member.nodeNo === 1);
    return head === undefined ? undefined : { type: "node", treeId: head.id, nodeId };
  }

  /** A late answer: to a host still waiting on the dialog, else as a new prompt. */
  private async resume(row: CardRow, answer: CardAnswer): Promise<boolean> {
    const { card } = row;
    const { owner, prompt } = card;
    if (owner.type !== "node" || this.options.rows.node(owner.nodeId) === undefined) return false;
    if (prompt.kind === "approval" && answer.kind === "approval" && answer.approve) {
      this.late.add(lateKey(owner.nodeId, prompt.request));
      if (answer.grant !== undefined) {
        this.grants.grant({
          threadId: owner.nodeId,
          tool: prompt.request.tool,
          grant: answer.grant,
        });
      }
    }
    if (row.dialogId !== undefined) {
      const host = (await this.options.hosts()).hostFor(owner.nodeId);
      if (host !== undefined) {
        const { delivered } = await host.connection.request("dialog.answer", {
          dialogId: row.dialogId,
          answer: dialogValue(answer),
        });
        if (delivered) return true;
      }
    }
    await this.options.tree.transact(async (tx) => {
      await unparkChild(tx, owner.nodeId);
      await tx.send({
        nodeId: owner.nodeId,
        requestId: `card:${card.id}:resume`,
        kind: "prompt",
        whenBusy: "followUp",
        text: resumeText(card, answer),
      });
    });
    this.options.nodes().refresh(owner.nodeId);
    return false;
  }
}

function lateKey(nodeId: string, request: Pick<ApprovalRequest, "tool" | "detail">): string {
  return JSON.stringify([nodeId, request.tool, request.detail]);
}
