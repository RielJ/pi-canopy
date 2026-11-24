/**
 * F1: whether a user's reply to a driver's plan is a clear yes. `launch_plan` launches only on a
 * clear yes, so a reply that asks for changes, says no, or asks a question never launches a plan.
 *
 * Conservative on purpose: a reply needs an approval word and no word that holds or changes the
 * plan. A refused yes costs the user one more "yes"; a wrong launch starts worktrees and runs.
 */

/** Words that approve a plan. */
const APPROVE =
  /\b(yes|yep|yeah|yup|ok|okay|sure|go|launch|launch it|approve|approved|lgtm|proceed|ship it|do it|sounds good|looks good)\b/;

/** Words that hold, refuse, or change a plan, even next to an approval word. */
const HOLD =
  /\b(no|nope|nah|not|don't|dont|do not|never|wait|hold|stop|cancel|change|instead|but|except|rather|revise|remove|drop|hmm)\b/;

/** F1: true only for a clear yes ("yes", "go ahead", "ok, launch it"). */
export function isClearApproval(text: string): boolean {
  const normalized = text.toLowerCase().replaceAll("\u2019", "'").trim();
  if (normalized === "" || normalized.includes("?")) return false;
  return APPROVE.test(normalized) && !HOLD.test(normalized);
}
