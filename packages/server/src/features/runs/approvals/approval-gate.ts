/**
 * Soft blocks (`@pi-canopy/shared/threads/approval`): a `beforeTool` gate that parks a call until
 * the user approves or denies it.
 *
 * pi-durable runs the whole `beforeTool` chain again on every wake (`ToolHooks.beforeTool`,
 * `dist/harness/types.d.ts:1101-1106`). So the gate reads the key it sleeps on: nothing yet parks
 * the call, an approval lets it run, a denial blocks it. The key is the request itself, which the
 * approval tracker reads back from the task graph.
 *
 * A message the user types while a call waits sets the call aside (`set-aside.ts`): a parked call
 * holds its tool round open, and pi-durable delivers a steer only after the round ends, so the
 * message would otherwise wait for the card. A set-aside call is blocked with a text that points
 * the model at the message.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineSignal, type HookApi } from "@earendil-works/pi-durable";
import { bool, obj, opt } from "@earendil-works/pi-schema";
import {
  APPROVAL_SIGNAL,
  type ApprovalRequest,
  approvalKey,
} from "@pi-canopy/shared/threads/approval";

/**
 * The user's answer, delivered to the parked tool task. `setAside`: the user sent a message instead
 * of answering. Optional, so values stored before it existed still match version 1.
 */
export const ApprovalSignal = defineSignal({
  name: APPROVAL_SIGNAL,
  version: 1,
  schema: obj({ approved: bool(), setAside: opt(bool()) }),
});

export type GateResult =
  | { readonly block: string }
  | { readonly sleep: { readonly signals: readonly ReturnType<typeof ApprovalSignal.key>[] } }
  | undefined;

/** The text the model gets for a denied call. */
export function deniedText(reason: string): string {
  return `The user denied this call (${reason}). Do not retry it: continue another way, or ask_user if you are stuck.`;
}

/** The text the model gets for a call the user set aside by sending a message. */
export const SET_ASIDE_TEXT =
  "Not run: the user sent a message instead of answering this call's approval. " +
  "Read their message first; call the tool again only if it still fits.";

/** Whether a grant (`approval-grants.ts`) already approves `request`. */
export type GrantCheck = (request: ApprovalRequest) => boolean;

type Answer = "approved" | "denied" | "set-aside";

async function readAnswer(
  api: Pick<HookApi, "readSignal">,
  request: ApprovalRequest,
  context: Context,
  granted?: GrantCheck,
): Promise<Answer | undefined> {
  if (granted?.(request) === true) return "approved";
  const state = await api.readSignal(ApprovalSignal, approvalKey(request), context);
  if (state === undefined) return undefined;
  // The gate sleeps without a deadline, so a key never expires; treat one that did as a denial.
  if (!("value" in state)) return "denied";
  if (state.value.setAside === true) return "set-aside";
  return state.value.approved ? "approved" : "denied";
}

/** Whether the user approved `request`, by a grant or a signal: undefined while nobody answered. */
export async function approvalAnswer(
  api: Pick<HookApi, "readSignal">,
  request: ApprovalRequest,
  context: Context,
  granted?: GrantCheck,
): Promise<boolean | undefined> {
  const answer = await readAnswer(api, request, context, granted);
  return answer === undefined ? undefined : answer === "approved";
}

/** Park the call until the user answers `request`; then let it run, or block it. */
export async function approvalGate(
  api: Pick<HookApi, "readSignal">,
  request: ApprovalRequest,
  context: Context,
  granted?: GrantCheck,
): Promise<GateResult> {
  const answer = await readAnswer(api, request, context, granted);
  switch (answer) {
    case undefined:
      return { sleep: { signals: [ApprovalSignal.key(approvalKey(request))] } };
    case "approved":
      return undefined;
    case "denied":
      return { block: deniedText(request.reason) };
    case "set-aside":
      return { block: SET_ASIDE_TEXT };
  }
}
