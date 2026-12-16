import { Sapling } from "@/lib/icons/sapling";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/errors";
import { PencilLineIcon } from "lucide-react";
import { DriverListRow } from "./driver-row";
import { useImproveThreads } from "./queries";

/**
 * W13.3, FR-I12: the project's drivers under the composer, open ones first, Done and Dropped
 * dimmed. The empty state's one action is `onDescribe`, which focuses the composer above.
 */
export function ImproveList({
  rootId,
  onDescribe,
}: {
  rootId: string | null;
  onDescribe: () => void;
}) {
  const threads = useImproveThreads(rootId);

  if (rootId !== null && threads.isPending) return <ImproveListSkeleton />;

  if (threads.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Can't load Grow threads</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          {errorMessage(threads.error)}
          <Button variant="outline" size="sm" onClick={() => void threads.refetch()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const rows = threads.data ?? [];
  if (rows.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia>
            <Sapling />
          </EmptyMedia>
          {/* W13.3's text, split into the title and its description. */}
          <EmptyTitle>Nothing to improve yet.</EmptyTitle>
          <EmptyDescription>Describe a feature to build above.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" className="pointer-coarse:h-10" onClick={onDescribe}>
            <PencilLineIcon data-icon="inline-start" />
            Describe a feature
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <ul
      aria-label="Grow threads"
      className="flex flex-col divide-y overflow-hidden rounded-xl border"
    >
      {rows.map((thread) => (
        <li key={thread.id}>
          <DriverListRow row={thread} />
        </li>
      ))}
    </ul>
  );
}

function ImproveListSkeleton() {
  return (
    <ul
      aria-label="Loading Grow threads"
      aria-busy
      className="flex flex-col divide-y rounded-xl border"
    >
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-32 sm:ml-auto" />
        </li>
      ))}
    </ul>
  );
}
