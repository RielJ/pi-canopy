import { openChatRowsQuery } from "@/features/chat-list/queries";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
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
 *
 * Returns whether the page may render. Under `/r/<root>` it is false until the every-project root
 * list names the root's project, and while the move is under way, so project B's view of the root
 * never shows (F47). A root in this project's loaded session list belongs here, so a tap in that
 * list does not wait. A failed list lets the page render. Paths without a root render at once.
 */
export function useWrongProjectRedirect(projectId: string): boolean {
  const { rootId } = useParams({ strict: false });
  const location = useLocation();
  const navigate = useNavigate();
  const roots = useAllRoots({ enabled: rootId !== undefined });
  // Only what the session list has loaded; this never asks for it.
  const { data: isListedHere = false } = useQuery({
    ...openChatRowsQuery(projectId),
    enabled: false,
    select: ({ chats }) => chats.some((chat) => chat.rootId === rootId),
  });
  const owner = roots.data?.find((root) => root.id === rootId)?.projectId;
  const target =
    owner === undefined || owner === projectId ? undefined : underProject(owner, location);

  useEffect(() => {
    // `navigate({ to })` needs a typed route; the target is only known as text. `href` also keeps
    // the base path (`/demo/`), which `history.replace` would drop.
    if (target !== undefined) void navigate({ href: target, replace: true });
  }, [navigate, target]);

  if (rootId === undefined || roots.isError) return true;
  return target === undefined && (isListedHere || roots.data !== undefined);
}
