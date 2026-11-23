import { NetworkIcon, SearchXIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

/** The canvas and the list both show these. */
export function NoThreadsYet() {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <NetworkIcon />
        </EmptyMedia>
        <EmptyTitle>No threads yet</EmptyTitle>
        <EmptyDescription>Threads you fork appear here as a graph.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function NoThreadsMatch({ onClear }: { onClear?: () => void }) {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchXIcon />
        </EmptyMedia>
        <EmptyTitle>No threads match</EmptyTitle>
        <EmptyDescription>Change the filter or clear it to see every thread.</EmptyDescription>
      </EmptyHeader>
      {onClear === undefined ? null : (
        <Button type="button" variant="outline" onClick={onClear}>
          Clear filter
        </Button>
      )}
    </Empty>
  );
}
