import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { contractRequest } from "@/lib/api/client";
import { apiErrorCode, errorMessage } from "@/lib/api/errors";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";

/** A link to a Terminal tab from before tabs became sessions: goes to the session it became. */
export function OldTabLink({ projectId, tabId }: { projectId: string; tabId: string }) {
  const session = useQuery({
    queryKey: ["sessionOfTab", tabId],
    queryFn: ({ signal }) => contractRequest("sessionOfTab", { params: { tabId }, signal }),
  });
  if (session.isSuccess) {
    const { treeId, threadId } = session.data;
    return (
      <Navigate
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ projectId, rootId: treeId, threadId }}
        replace
      />
    );
  }
  if (session.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner aria-label="Finding the session" />
      </div>
    );
  }
  const isGone = apiErrorCode(session.error) === "not_found";
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <p role="alert" className="max-w-sm text-sm text-muted-foreground">
        {isGone ? "This tab has no session any more." : errorMessage(session.error)}
      </p>
      <div className="flex gap-2">
        {isGone ? null : (
          <Button type="button" size="sm" onClick={() => void session.refetch()}>
            Try again
          </Button>
        )}
        <Button asChild variant="outline" size="sm">
          <Link to="/p/$projectId/terminal/all" params={{ projectId }}>
            All sessions
          </Link>
        </Button>
      </div>
    </div>
  );
}
