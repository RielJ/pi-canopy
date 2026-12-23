/** The project pages a switch can land on: each section's top page. */
export type SwitchTarget =
  | "/p/$projectId"
  | "/p/$projectId/terminal"
  | "/p/$projectId/next"
  | "/p/$projectId/improve"
  | "/p/$projectId/settings";

/**
 * Where switching projects goes from `pathname` (FR-U4): the same page under the new project. A
 * root, a thread or an Improve chat belongs to the old project, so those land on their section's
 * top page instead (a thread on Terminals, a root on Graph, an Improve chat on Improve).
 */
export function switchTarget(pathname: string): SwitchTarget {
  const rest = pathname.replace(/^\/p\/[^/]+/, "") || "/";
  if (rest.startsWith("/next")) return "/p/$projectId/next";
  if (rest.startsWith("/improve")) return "/p/$projectId/improve";
  if (rest.startsWith("/settings")) return "/p/$projectId/settings";
  if (rest.startsWith("/terminal") || /^\/r\/[^/]+\/t\//.test(rest))
    return "/p/$projectId/terminal";
  return "/p/$projectId";
}
