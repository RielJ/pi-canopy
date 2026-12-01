/**
 * Soft blocks (`@pi-canopy/shared/threads/approval`): a `beforeTool` gate that parks a call until
 * the user approves or denies it.
 *
 * pi-durable runs the whole `beforeTool` chain again on every wake (`ToolHooks.beforeTool`,
 * `dist/harness/types.d.ts:1101-1106`). So the gate reads the key it sleeps on: nothing yet parks
 * the call, an approval lets it run, a denial blocks it. The key is the request itself, which the
 * approval tracker reads back from the task graph.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineSignal, type HookApi } from "@earendil-works/pi-durable";
import { bool, obj } from "@earendil-works/pi-schema";
import {
  APPROVAL_SIGNAL,
  type ApprovalRequest,
  approvalKey,
} from "@pi-canopy/shared/threads/approval";

/** The user's answer, delivered to the parked tool task. */
export const ApprovalSignal = defineSignal({
  name: APPROVAL_SIGNAL,
  version: 1,
  schema: obj({ approved: bool() }),
});

export type GateResult =
  | { readonly block: string }
  | { readonly sleep: { readonly signals: readonly ReturnType<typeof ApprovalSignal.key>[] } }
  | undefined;

/** The text the model gets for a denied call. */
export function deniedText(reason: string): string {
  return `The user denied this call (${reason}). Do not retry it: continue another way, or ask_user if you are stuck.`;
}

/** Whether a grant (`approval-grants.ts`) already approves `request`. */
export type GrantCheck = (request: ApprovalRequest) => boolean;

/** Whether the user answered `request`, by a grant or a signal: undefined while nobody has. */
export async function approvalAnswer(
  api: Pick<HookApi, "readSignal">,
  request: ApprovalRequest,
  context: Context,
  granted?: GrantCheck,
): Promise<boolean | undefined> {
  if (granted?.(request) === true) return true;
  const state = await api.readSignal(ApprovalSignal, approvalKey(request), context);
  if (state === undefined) return undefined;
  // The gate sleeps without a deadline, so a key never expires; treat one that did as a denial.
  return "value" in state ? state.value.approved : false;
}

/** Park the call until the user answers `request`; then let it run, or block it. */
export async function approvalGate(
  api: Pick<HookApi, "readSignal">,
  request: ApprovalRequest,
  context: Context,
  granted?: GrantCheck,
): Promise<GateResult> {
  const answer = await approvalAnswer(api, request, context, granted);
  if (answer === undefined)
    return { sleep: { signals: [ApprovalSignal.key(approvalKey(request))] } };
  return answer ? undefined : { block: deniedText(request.reason) };
}
