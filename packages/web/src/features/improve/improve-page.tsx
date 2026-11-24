import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/errors";
import { ImproveComposer } from "./improve-composer";
import { ImproveConfigForm } from "./improve-config-form";
import { ImproveList } from "./improve-list";
import { useImprove } from "./queries";

/**
 * `/improve` (W13.3): describe a change to pi-canopy at the top, the Improve threads below. Without
 * a repo path, the page asks for one first (W13.2).
 */
export function ImprovePage() {
  const improve = useImprove();
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6">
      <h1 className="sr-only">Improve</h1>
      <ImproveBody improve={improve} />
    </div>
  );
}

function ImproveBody({ improve }: { improve: ReturnType<typeof useImprove> }) {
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
  if (improve.data.repoPath === null) return <ImproveConfigForm />;
  return (
    <>
      <ImproveComposer />
      <ImproveList rootId={improve.data.rootId} />
    </>
  );
}
