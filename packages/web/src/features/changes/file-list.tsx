import { cn } from "@/lib/utils";
import type { FileChange, TreeChangesNode } from "@pi-canopy/shared/changes/changes";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { MessageSquareIcon, NetworkIcon } from "lucide-react";
import { useMemo } from "react";
import { countLines, filesByFolder, splitPath, type LineCounts } from "./changes-model";
import { StatusDot } from "./node-dot";

const CHANGE = {
  added: { letter: "A", label: "Added", tone: "text-emerald-600 dark:text-emerald-400" },
  modified: { letter: "M", label: "Modified", tone: "text-amber-600 dark:text-amber-400" },
  deleted: { letter: "D", label: "Deleted", tone: "text-red-600 dark:text-red-400" },
} as const satisfies Record<FileChange["change"], object>;

/** `M`, `A` or `D`, spoken as a word. */
export function ChangeLetter({ change }: { change: FileChange["change"] }) {
  const { letter, label, tone } = CHANGE[change];
  return (
    <span className="flex size-4 shrink-0 items-center justify-center rounded bg-muted">
      <span aria-hidden className={cn("font-mono text-[10px] leading-none font-semibold", tone)}>
        {letter}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** `+12 −3`. */
export function Counts({ added, removed }: LineCounts) {
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>{" "}
      <span className="text-red-600 dark:text-red-400">−{removed}</span>
    </span>
  );
}

/** How many comments a file has that were not sent yet. */
function CommentCount({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-primary tabular-nums">
      <MessageSquareIcon aria-hidden className="size-3" />
      {count}
      <span className="sr-only">{count === 1 ? "comment" : "comments"}</span>
    </span>
  );
}

/** A file of the view and the node that changed it. */
export type NodeFile = { readonly nodeId: string; readonly file: FileChange };

export function isSameFile(a: NodeFile | undefined, b: NodeFile): boolean {
  return a !== undefined && a.nodeId === b.nodeId && a.file.path === b.file.path;
}

type ListProps = {
  readonly current: NodeFile | undefined;
  readonly onSelect: (file: NodeFile) => void;
  readonly commentsOn: (path: string) => number;
};

/** One node's changed files under their folders. */
export function FileList({
  nodeId,
  files,
  current,
  onSelect,
  commentsOn,
}: ListProps & { nodeId: string; files: readonly FileChange[] }) {
  const folders = useMemo(() => filesByFolder(files), [files]);
  return folders.map(({ folder, files: inFolder }) => (
    <div key={folder} className="flex flex-col">
      {folder === "" ? null : (
        // Cut at the start: the last folders tell files apart.
        <p
          title={folder}
          className="truncate px-2 pt-2 pb-1 text-left font-mono text-xs text-muted-foreground [direction:rtl]"
        >
          <bdi>{folder}</bdi>
        </p>
      )}
      <ul>
        {inFolder.map((file) => {
          const isCurrent = isSameFile(current, { nodeId, file });
          return (
            <li key={file.path}>
              <button
                type="button"
                title={file.path}
                aria-current={isCurrent ? "true" : undefined}
                onClick={() => onSelect({ nodeId, file })}
                className={cn(
                  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:h-11",
                  isCurrent && "bg-muted",
                )}
              >
                <ChangeLetter change={file.change} />
                <span className="min-w-0 flex-1 truncate font-mono text-small">
                  {splitPath(file.path).name}
                </span>
                <CommentCount count={commentsOn(file.path)} />
                {file.hunks.length === 0 ? null : <Counts {...countLines([file])} />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  ));
}

/**
 * Every node's changed files, grouped by node, with sub-heads as headings over theirs. A node that
 * changed nothing in this scope is left out.
 */
export function TreeFileList({
  nodes,
  current,
  onSelect,
  commentsOn,
}: ListProps & { nodes: readonly TreeChangesNode[] }) {
  const parents = new Set(
    nodes.flatMap(({ subHeadId, files }) =>
      subHeadId === null || files.length === 0 ? [] : [subHeadId],
    ),
  );
  return nodes
    .filter(({ threadId, files }) => files.length > 0 || parents.has(threadId))
    .map((node) => (
      <section
        key={node.threadId}
        aria-label={node.title}
        className={cn("pt-2 first:pt-0", node.subHeadId !== null && "ml-3")}
      >
        <h3 className="flex h-7 min-w-0 items-center gap-2 px-2 text-small font-medium">
          {parents.has(node.threadId) ? (
            <NetworkIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <StatusDot status={node.status} />
          )}
          <span className="min-w-0 flex-1 truncate" title={node.title}>
            {node.title}
          </span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {formatThreadStatus(node.status)}
          </span>
        </h3>
        <FileList
          nodeId={node.threadId}
          files={node.files}
          current={current}
          onSelect={onSelect}
          commentsOn={commentsOn}
        />
      </section>
    ));
}
