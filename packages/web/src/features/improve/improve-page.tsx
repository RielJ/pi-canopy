import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/errors";
import { useActiveProject } from "@/features/projects/active-project";
import { ImproveComposer } from "./improve-composer";
import { ImproveList } from "./improve-list";
import { useImproveRoot } from "./queries";
import { useRef } from "react";

/**
 * `/p/$projectId/improve` (FR-I1, FR-P5): describe a feature at the top, this project's drivers
 * below. Before the first Start the list shows its empty state under the composer; its one
 * action puts the caret in the composer.
 */
export function ImprovePage() {
  const improve = useImproveRoot();
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6">
      <h1 className="sr-only">Improve</h1>
      <ImproveBody improve={improve} />
    </div>
  );
}

function ImproveBody({ improve }: { improve: ReturnType<typeof useImproveRoot> }) {
  const { projectId } = useActiveProject();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  if (improve.isPending) {
    return <Skeleton aria-label="Loading Improve" className="h-36 w-full rounded-[14px]" />;
  }
  if (improve.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Can't load Improve</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          {errorMessage(improve.error)}
          <Button variant="outline" size="sm" onClick={() => void improve.refetch()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <>
      <ImproveComposer projectId={projectId} inputRef={composerRef} />
      <ImproveList rootId={improve.data} onDescribe={() => composerRef.current?.focus()} />
    </>
  );
}
