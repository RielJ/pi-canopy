import { Sapling } from "@/lib/icons/sapling";
import { PlusIcon, SearchXIcon, UnlinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

/** The canvas and the list both show these. `onCreateRoot` adds the one action: a new root. */
export function NoThreadsYet({ onCreateRoot }: { onCreateRoot?: () => void }) {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyMedia>
          <Sapling />
        </EmptyMedia>
        <EmptyTitle>No threads yet</EmptyTitle>
        <EmptyDescription>Start a root; the threads you fork from it appear here.</EmptyDescription>
      </EmptyHeader>
      {onCreateRoot === undefined ? null : (
        <Button type="button" variant="outline" onClick={onCreateRoot}>
          <PlusIcon data-icon="inline-start" />
          Plant a root
        </Button>
      )}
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

/** `/r/<id>` for a root that neither the roots list nor the graph has. */
export function RootNotFound({ onShowAll }: { onShowAll: () => void }) {
  return (
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <UnlinkIcon />
        </EmptyMedia>
        <EmptyTitle>Root not found</EmptyTitle>
        <EmptyDescription>It may have been deleted, or the link is wrong.</EmptyDescription>
      </EmptyHeader>
      <Button type="button" variant="outline" onClick={onShowAll}>
        Show all roots
      </Button>
    </Empty>
  );
}
