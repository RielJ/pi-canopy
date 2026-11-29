/**
 * Tree workflow K2: one nudge after a silent stop. A Build node whose launch input settled without
 * calling `finish` gets one server input telling it to finish. The nudge is recorded as
 * `ThreadDoc.build.nudgedFor` in the same commit, so it is sent at most once per launch, also after
 * a restart. A second stop takes the auto-complete path: the node goes Done with no passing gate,
 * and its parent judges it (`needsParent`): it reopens the node with guidance, drops it, or asks
 * the user.
 *
 * Nothing is sent while the node waits on someone: an `ask_user` question, a tool approval, or an
 * open ask. Its run resumes when they answer, and the next stop is judged then.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type { ThreadRuntime } from "./derive-status";

/** The request id prefix of a nudge input; the launch's `requestId` follows it. */
export const NUDGE_REQUEST_PREFIX = "nudge:";

export const STOP_NUDGE_TEXT =
  "You stopped without calling finish. If the work is done, commit it and call finish with your " +
  "note. If you cannot finish it, call finish anyway and name what is missing in `gaps`, so your " +
  "parent can decide. Do not stop again without calling finish.";

/**
 * What a stop of `doc`'s latest launch starts:
 * - `wait`: nothing yet. The node waits on the user, an approval or an ask. (The run state is
 *   not read: it can lag the settled input, and the service rechecks that the launch settled.)
 * - `nudge`: the one nudge of this launch.
 * - `complete`: the auto-complete path, as before K2. The launch called `finish`, was already
 *   nudged, or the thread is not a `feature_build` node launched from a plan. A hand-made branch has no
 *   gate, so `finish` cannot make it Done (K1b) and a nudge would only add a turn.
 */
export type StopAction = "wait" | "nudge" | "complete";

/**
 * Whether the node waits on the user (`ask_user`, an approval) or on an ask's answer.
 * `turn_finished` is not waiting: the `text` Needs-you mode (the default) sets it on every final
 * answer, so it is exactly the silent stop the nudge is for.
 */
export function waitsOnSomeone(
  runtime: Pick<ThreadRuntime, "needsYou" | "approvals" | "openAsk">,
): boolean {
  const asked = runtime.needsYou !== null && runtime.needsYou !== "turn_finished";
  return asked || runtime.approvals.length > 0 || runtime.openAsk !== null;
}

export function stopAction(input: {
  readonly doc: ThreadDoc;
  /** The node's role. Tree-roles FR-P4: only a `feature_build` node has a judging parent. */
  readonly role: ThreadRole | undefined;
  /** {@link waitsOnSomeone} of the node's runtime. */
  readonly waiting: boolean;
}): StopAction {
  const { doc } = input;
  const launch = doc.build?.requestId;
  if (
    input.role !== "feature_build" ||
    doc.kind === "head" ||
    doc.lifecycle !== "active" ||
    doc.planId === undefined ||
    launch === undefined
  ) {
    return "complete";
  }
  if (input.waiting) return "wait";
  const build = doc.build;
  if (build?.finishedFor === launch || build?.nudgedFor === launch) return "complete";
  return "nudge";
}
