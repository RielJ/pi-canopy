import { useLocation, useParams, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useAllRoots } from "./queries";

/** `/p/B/r/x/t/y` under project `A`: `/p/A/r/x/t/y`. Search and hash are kept. */
export function underProject(
  projectId: string,
  { pathname, searchStr, hash }: { pathname: string; searchStr: string; hash: string },
): string {
  const rest = pathname.replace(/^\/p\/[^/]+/, "");
  return `/p/${encodeURIComponent(projectId)}${rest}${searchStr}${hash === "" ? "" : `#${hash}`}`;
}

/**
 * AC-P1: a root link opened under another project (`/p/B/r/<root>/…` for a root of project A)
 * moves to the same path under `/p/A/`. A root with no `projectId` stays where it is.
 */
export function useWrongProjectRedirect(projectId: string): void {
  const { rootId } = useParams({ strict: false });
  const location = useLocation();
  const { history } = useRouter();
  const roots = useAllRoots({ enabled: rootId !== undefined });
  const owner = roots.data?.find((root) => root.id === rootId)?.projectId;
  const target =
    owner === undefined || owner === projectId ? undefined : underProject(owner, location);

  useEffect(() => {
    // `navigate({ to })` needs a typed route; the target is only known as text.
    if (target !== undefined) history.replace(target);
  }, [history, target]);
}
