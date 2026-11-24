import { GitMergeIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import { useResolveIntegration } from "./queries";

/**
 * FR-M2: a build node whose branch conflicted with the feature branch is Needs you. **I resolved
 * it** asks the server to commit the merge in the integration worktree; a 409 names the files that
 * are still unmerged. On success the node leaves Needs you and this notice goes away. "Let agent
 * resolve" is not built yet.
 */
export function ResolveIntegration({ threadId }: { threadId: string }) {
  const resolve = useResolveIntegration(threadId);
  return (
    // A standing notice, not an interruption: `region`, so it is not announced on every visit.
    <Alert
      role="region"
      aria-label="Integration conflict"
      className="mx-auto mt-3 w-[calc(100%-2rem)] max-w-[calc(48rem-2rem)]"
    >
      <GitMergeIcon aria-hidden />
      <AlertTitle>Merge into the feature branch has a conflict</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-2">
        <p>Resolve the conflicted files in the feature's integration worktree, then confirm.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="lg"
            disabled={resolve.isPending || resolve.isSuccess}
            aria-busy={resolve.isPending || undefined}
            className="pointer-coarse:h-10"
            onClick={() => resolve.mutate()}
          >
            {resolve.isPending ? <Spinner data-icon="inline-start" /> : null}I resolved it
          </Button>
        </div>
        {resolve.isError ? (
          <p role="alert" className="break-words text-destructive">
            {errorMessage(resolve.error)}
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
