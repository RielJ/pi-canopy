import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isNodeRef, numberHint } from "@/features/threads/node-tag";
import { cn } from "@/lib/utils";
import type { FileChange, TreeChangesNode } from "@pi-canopy/shared/changes/changes";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { countLines } from "./changes-model";
import { Counts } from "./file-list";
import { StatusDot } from "./node-dot";

const ALL_NODES = "All nodes";

export function fileCount(files: readonly FileChange[]): string {
  return `${files.length} ${files.length === 1 ? "file" : "files"}`;
}

/** Picks one node of a HEAD's subtree, or all of them. `[` and `]` step without opening it. */
export function NodePicker({
  nodes,
  nodeId,
  onPick,
}: {
  /** Every node with recorded turns, with all its changes. */
  nodes: readonly TreeChangesNode[];
  nodeId: string | undefined;
  onPick: (nodeId: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const pick = (id: string | undefined) => {
    setOpen(false);
    onPick(id);
  };
  const current = nodes.find(({ threadId }) => threadId === nodeId);
  const byId = new Map(nodes.map((node) => [node.threadId, node]));
  /** By title, ID or number: an item's value is its thread id, whose letters match too much. */
  const matches = (threadId: string, search: string): number => {
    const node = byId.get(threadId);
    const wanted = search.trim();
    const title = node?.title ?? ALL_NODES;
    if (node !== undefined && isNodeRef(node, wanted)) return 1;
    return title.toLowerCase().includes(wanted.toLowerCase()) ? 1 : 0;
  };
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="min-w-0 pointer-coarse:h-11">
          <span className="sr-only">Node: </span>
          <span className="truncate">{current?.title ?? ALL_NODES}</span>
          <ChevronDownIcon aria-hidden className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(28rem,calc(100vw-2rem))] p-0">
        <Command label="Filter nodes" filter={matches}>
          <CommandInput placeholder="Filter nodes" />
          <CommandList>
            <CommandEmpty>No node matches.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="all"
                data-checked={nodeId === undefined}
                onSelect={() => pick(undefined)}
              >
                <span className="min-w-0 flex-1 truncate">{ALL_NODES}</span>
              </CommandItem>
              {nodes.map(({ threadId, title, number, nodeLabel, status, files, subHeadId }) => (
                <CommandItem
                  key={threadId}
                  value={threadId}
                  data-checked={threadId === nodeId}
                  onSelect={() => pick(threadId)}
                  className={cn(subHeadId !== null && "pl-6")}
                >
                  <StatusDot status={status} />
                  <span
                    title={numberHint({ nodeLabel, number })}
                    className="shrink-0 font-mono text-xs text-muted-foreground"
                  >
                    {nodeLabel}
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={title}>
                    {title}
                  </span>
                  <span className="sr-only">{formatThreadStatus(status)}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{fileCount(files)}</span>
                  <Counts {...countLines(files)} />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
