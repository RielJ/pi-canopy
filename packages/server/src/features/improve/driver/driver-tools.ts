/**
 * The driver's own tools: `launch_plan` (FR-I5) and `propose_complete` (FR-I11). Both refuse any
 * thread that is not a driver (`isDriver`).
 *
 * `launch_plan` launches a pending plan only when the newest user message after the
 * `propose_threads` result that made the plan is a clear yes (`isClearApproval`, F1): the agent
 * must not launch without approval, and "no" or "change X" is not approval. It
 * calls the same `launch` the card's Launch calls, with one requestId per plan, so a rerun after a
 * crash finds the launch done (`PlanService.launch` returns the launched plan for its own
 * requestId) and creates nothing. Its optional `brief` (F3) is the feature brief of the plan's
 * first launch; without it the launcher writes one from the plan (`planBrief`).
 *
 * `propose_complete` writes nothing of its own: the pending Feature complete card is its newest
 * successful result in the driver's history while the driver is active (`pendingCompletion`).
 */
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import {
  defineTool,
  type EntryRecord,
  type ToolRegistration,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import {
  LAUNCH_PLAN_TOOL_NAME,
  LaunchPlanArgsSchema,
  type LaunchPlanResult,
  PROPOSE_COMPLETE_TOOL_NAME,
  ProposeCompleteArgsSchema,
  type ProposeCompleteResult,
  ProposeCompleteResultSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { type HandoffDoc, renderHandoff } from "@pi-canopy/shared/threads/handoff";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-role";
import { driverTreesOf, type PiDriverTrees } from "@/features/feature-roots/driver-trees";
import type { FeatureBrief } from "@/features/feature-roots/launch/feature-launch";
import type { Plan } from "@pi-canopy/shared/threads/plan";
import { z } from "zod";
import { launchedRootOf } from "@/features/plans/plan-after";
import type { PlanService } from "@/features/plans/plan-service";
import { livePlanWarnings } from "@/features/threads/forks/propose-threads";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { isDriver } from "../start";
import { isClearApproval } from "./approval";

/** Request-id prefix of the build input a driver's `launch_plan` sends (tree metrics read it). */
export const LAUNCH_PLAN_REQUEST_PREFIX = "launch_plan:";

type DriverProjection = Pick<ThreadProjection, "ready" | "thread" | "threads">;

/** `PlanService.launch`: the card's Launch, plus the brief the driver wrote (F3). */
export type LaunchPlan = PlanService["launch"];

export type DriverToolOptions = {
  readonly projection: () => DriverProjection;
  readonly plans: () => { ready(): Promise<void>; get(id: string): Plan | undefined };
  readonly launch: LaunchPlan;
  /** The driver's pi trees, which are HEAD-led. */
  readonly piHeads?: () => Pick<PiDriverTrees, "headsOf"> | undefined;
};

export const NOT_A_DRIVER = "Only a feature driver can call this tool.";
/** FR-L4: the HEAD, not the driver, marks a HEAD-led feature done. */
export const HEAD_MARKS_DONE =
  "This feature's HEAD marks it done; the user or the HEAD merges it from there.";
/** The feature brief of a handoff doc: its title, the rendered doc, and the bar the root keeps. */
function handoffBrief(handoff: HandoffDoc, plan: Plan): FeatureBrief {
  return {
    title: handoff.title,
    text: renderHandoff({ handoff, branches: plan.branches }),
    handoff: { goal: handoff.goal, acceptanceBar: handoff.acceptanceBar },
  };
}

/** FR-H1, multi-tree Grow FR-T3: each plan's first launch must carry the handoff doc. */
export const NO_HANDOFF =
  "Each new tree needs brief: the handoff doc (title, goal, acceptanceBar, constraints, " +
  "decisions, escalation). Call launch_plan again with it.";
export const NO_APPROVAL =
  "The user has not clearly approved this plan. Ask the user to approve it, end your turn, and " +
  "call launch_plan only after they reply with a clear yes.";
export const PROPOSE_COMPLETE_RESULT_TEXT =
  "The Feature complete card is shown. End your turn: the user confirms it.";

/** The requestId of a driver's launch of `planId`: one per plan, so a rerun repeats it. */
export function launchPlanRequestId(planId: string): string {
  return `${LAUNCH_PLAN_REQUEST_PREFIX}${planId}`;
}

const SCAN_PAGE = 100;

/** Visit `conversationId`'s entries newest first until `visit` returns a value. */
export async function findNewest<T>(
  tx: Tx,
  conversationId: ConversationId,
  visit: (entry: EntryRecord) => T | undefined,
): Promise<T | undefined> {
  let cursor: Parameters<Tx["scanEntries"]>[2];
  do {
    const page = await tx.scanEntries({ conversationId, order: "descending" }, SCAN_PAGE, cursor);
    for (const entry of page.items) {
      const found = visit(entry);
      if (found !== undefined) return found;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return undefined;
}

function toolResultOf(entry: EntryRecord) {
  if (!ToolResultEntry.is(entry)) return undefined;
  const message = entry.model?.[0];
  return message?.role === "toolResult" ? message : undefined;
}

/** The text of a user entry's message, or "" for an entry with no user text. */
function userText(entry: EntryRecord): string {
  const message = entry.model?.[0];
  if (message?.role !== "user") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/**
 * FR-I5, F1: whether the newest user message after the `propose_threads` result `toolCallId` is
 * a clear yes. False when no user message follows the proposal or the proposal is not found.
 */
export async function approvedAfter(
  tx: Tx,
  conversationId: ConversationId,
  toolCallId: string,
): Promise<boolean> {
  const found = await findNewest(tx, conversationId, (entry) => {
    if (UserEntry.is(entry)) return isClearApproval(userText(entry));
    return toolResultOf(entry)?.toolCallId === toolCallId ? false : undefined;
  });
  return found === true;
}

/**
 * FR-I11: the summary of the driver's pending Feature complete card: its newest successful
 * `propose_complete` result. The caller checks that the driver is still active.
 */
export async function pendingCompletion(
  tx: Tx,
  conversationId: ConversationId,
): Promise<ProposeCompleteResult | undefined> {
  return findNewest(tx, conversationId, (entry) => {
    const result = toolResultOf(entry);
    if (result?.toolName !== PROPOSE_COMPLETE_TOOL_NAME || result.isError) return undefined;
    const parsed = ProposeCompleteResultSchema.safeParse(result.details);
    return parsed.success ? parsed.data : undefined;
  });
}

function parameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

const failed = (text: string) => ({ output: [{ type: "text" as const, text }], isError: true });

export function createDriverTools({
  projection,
  plans,
  launch,
  piHeads,
}: DriverToolOptions): ToolRegistration[] {
  async function driver(threadId: string): Promise<boolean> {
    const built = projection();
    await built.ready();
    return isDriver(built, threadId);
  }

  /** One of the driver's trees is HEAD-led (multi-tree Grow FR-T2; launched since B1). */
  function headLed(threadId: string): boolean {
    const built = projection();
    const legacy = built.thread(threadId)?.doc.featureRootId;
    const legacyRoot = legacy === undefined ? undefined : built.thread(legacy);
    if (legacyRoot !== undefined && isHeadLed(legacyRoot.doc)) return true;
    if ((piHeads?.()?.headsOf(threadId).length ?? 0) > 0) return true;
    return driverTreesOf(built, threadId).some((tree) => isHeadLed(tree.doc));
  }

  const launchPlan = defineTool({
    name: LAUNCH_PLAN_TOOL_NAME,
    description:
      "Drivers only: launch a plan you proposed with propose_threads. Call it only after the " +
      "user replied to your proposal with a clear yes; a reply asking for changes is not a yes.",
    parameters: parameters(LaunchPlanArgsSchema),
    // A rerun repeats the launch's requestId, which `launch` answers with the launched plan.
    replay: "safe",
    execute: async (rawArgs, api, context) => {
      const args = LaunchPlanArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      const threadId = String(api.conversationId);
      if (!(await driver(threadId))) return failed(NOT_A_DRIVER);
      const store = plans();
      await store.ready();
      const plan = store.get(args.data.planId);
      if (plan === undefined || plan.threadId !== threadId) {
        return failed(`No plan ${args.data.planId} of yours. Use the planId from propose_threads.`);
      }
      const requestId = launchPlanRequestId(plan.id);
      const ours = plan.state === "launched" && plan.launched.requestId === requestId;
      if (plan.state !== "pending" && !ours) {
        return failed(`Plan ${plan.id} is ${plan.state}, not pending.`);
      }
      // Multi-tree Grow FR-T4: a new plan is a new tree, so a HEAD-led tree does not refuse it.
      const approved = await api.commit(
        (tx) => approvedAfter(tx, api.conversationId, plan.toolCallId),
        context,
      );
      if (!approved) return failed(NO_APPROVAL);
      // FR-H1, FR-T3: each plan's first launch creates a tree and carries its handoff doc; a
      // relaunch of a launched plan does not need it.
      const { brief: handoff } = args.data;
      if (handoff === undefined && !ours) return failed(NO_HANDOFF);
      // W12.6: the user's yes came after the card and the tool result named the warnings.
      const confirmedWarnings = livePlanWarnings({
        branches: plan.branches,
        projection: projection(),
      });
      const outcome = await launch(
        handoff === undefined
          ? { planId: plan.id, requestId, confirmedWarnings }
          : { planId: plan.id, requestId, brief: handoffBrief(handoff, plan), confirmedWarnings },
      );
      if (outcome.kind !== "ok") return failed(outcome.message);
      if (outcome.plan.state !== "launched") return failed(`Plan ${plan.id} was not launched.`);
      // The stored row, not the projection: the launch's commit counted the wave (`countWave`),
      // and the projection may not have seen it yet.
      const seed = projection().thread(threadId)?.doc;
      if (seed === undefined) return failed(NOT_A_DRIVER);
      const waves = await api.commit(
        async (tx) => (await tx.doc(ThreadDocs, threadId, seed)).waves,
        context,
      );
      // FR-T1: this plan's own tree. `stampNode` read each node from the projection, so it has them.
      const rootId = launchedRootOf(outcome.plan, projection());
      if (rootId === undefined || waves === undefined || waves < 1) {
        return failed(`Plan ${plan.id} launched, but it has no feature root or wave.`);
      }
      const details: LaunchPlanResult = {
        planId: plan.id,
        featureRootId: rootId,
        wave: waves,
        threadIds: outcome.plan.launched.threadIds,
      };
      return {
        output: [{ type: "text", text: JSON.stringify(details) }],
        details,
      };
    },
  });

  const proposeComplete = defineTool({
    name: PROPOSE_COMPLETE_TOOL_NAME,
    description:
      "Drivers only: when every part of the feature has shipped, show the user a Feature " +
      "complete card with your summary, then end your turn.",
    parameters: parameters(ProposeCompleteArgsSchema),
    // Writes nothing: the card is this call's result.
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = ProposeCompleteArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      if (!(await driver(String(api.conversationId)))) return failed(NOT_A_DRIVER);
      if (headLed(String(api.conversationId))) return failed(HEAD_MARKS_DONE);
      const details: ProposeCompleteResult = { summary: args.data.summary };
      return { output: [{ type: "text", text: PROPOSE_COMPLETE_RESULT_TEXT }], details };
    },
  });

  return [launchPlan, proposeComplete];
}
