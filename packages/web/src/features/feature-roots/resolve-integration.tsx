import { BotIcon, GitMergeIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiErrorFiles, errorMessage } from "@/lib/api/errors";
import { FileList } from "./feature-root-details";
import { useAgentResolveIntegration, useResolveIntegration } from "./queries";

/**
 * FR-M2: a build node whose branch conflicted with the feature branch is Needs you. **I resolved
 * it** asks the server to commit the merge in the integration worktree; a 409 names the files that
 * are still unmerged. On success the node leaves Needs you and this notice goes away. **Let agent
 * resolve** starts the node's agent on the conflict instead; its run ends with the same check.
 */
export function ResolveIntegration({ threadId }: { threadId: string }) {
  const resolve = useResolveIntegration(threadId);
  const agent = useAgentResolveIntegration(threadId);
  const busy = resolve.isPending || agent.isPending;
  const error = resolve.error ?? agent.error;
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
            disabled={busy || resolve.isSuccess}
            aria-busy={resolve.isPending || undefined}
            className="pointer-coarse:h-10"
            onClick={() => {
              agent.reset();
              resolve.mutate();
            }}
          >
            {resolve.isPending ? <Spinner data-icon="inline-start" /> : null}I resolved it
          </Button>
          <Button
            type="button"
            size="lg"
            variant="outline"
            disabled={busy || resolve.isSuccess || agent.isSuccess}
            aria-busy={agent.isPending || undefined}
            className="pointer-coarse:h-10"
            onClick={() => {
              resolve.reset();
              agent.mutate();
            }}
          >
            {agent.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <BotIcon data-icon="inline-start" aria-hidden />
            )}
            Let agent resolve
          </Button>
        </div>
        {agent.isSuccess ? (
          <p className="text-muted-foreground">
            The agent is resolving the conflict. When it finishes, the merge is checked again.
          </p>
        ) : null}
        {error !== null ? (
          <div role="alert" className="flex min-w-0 flex-col gap-2">
            <p className="break-words text-destructive">{errorMessage(error)}</p>
            <FileList label="Unmerged files" files={apiErrorFiles(error)} />
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
