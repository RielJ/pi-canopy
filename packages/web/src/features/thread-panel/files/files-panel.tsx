import { Button } from "@/components/ui/button";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { ChevronRightIcon, FileIcon, FolderIcon } from "lucide-react";
import { useMemo, useState } from "react";
import {
  fileTree,
  parseDiff,
  type DiffFile,
  type FileChange,
  type FileTreeNode,
} from "./files-model";
import { useThreadStats } from "../overview/queries";
import { useThreadDiff } from "./queries";

const CHANGE_LABEL = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
} as const satisfies Record<FileChange, string>;

const ROW =
  "flex w-full min-w-0 items-center gap-1.5 rounded-md py-0.5 pr-1 text-left text-xs hover:bg-muted focus-visible:bg-muted focus-visible:outline-none pointer-coarse:py-2";

function Counts({ file }: { file: DiffFile }) {
  if (file.binary) return <span className="shrink-0 text-muted-foreground">binary</span>;
  return (
    <span className="shrink-0 font-mono tabular-nums">
      {file.added === 0 ? null : (
        <span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span>
      )}
      {file.added !== 0 && file.removed !== 0 ? " " : null}
      {file.removed === 0 ? null : (
        <span className="text-red-600 dark:text-red-400">−{file.removed}</span>
      )}
    </span>
  );
}

function FileRow({
  file,
  name,
  depth,
  onOpen,
}: {
  file: DiffFile;
  name: string;
  depth: number;
  onOpen?: (file: DiffFile) => void;
}) {
  const label =
    file.change === "renamed" && file.oldPath !== undefined
      ? `${file.oldPath} → ${file.path}`
      : file.path;
  const body = (
    <>
      <FileIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span
        className={cn(
          "min-w-0 flex-1 truncate font-mono",
          file.change === "deleted" && "text-muted-foreground line-through",
        )}
        title={label}
      >
        {name}
      </span>
      {file.outsideOwns ? (
        <span className="shrink-0 rounded-sm bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300">
          outside owns
        </span>
      ) : null}
      <span className="sr-only">{CHANGE_LABEL[file.change]}</span>
      <Counts file={file} />
    </>
  );
  const style = { paddingLeft: `${depth * 12 + 4}px` };
  return (
    <li>
      {onOpen === undefined ? (
        <div className={ROW} style={style}>
          {body}
        </div>
      ) : (
        <button
          type="button"
          className={ROW}
          style={style}
          aria-label={`${label}, ${CHANGE_LABEL[file.change]}`}
          onClick={() => onOpen(file)}
        >
          {body}
        </button>
      )}
    </li>
  );
}

function FolderRow({
  node,
  depth,
  onOpen,
}: {
  node: Extract<FileTreeNode, { kind: "folder" }>;
  depth: number;
  onOpen?: (file: DiffFile) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <li>
      <button
        type="button"
        className={ROW}
        style={{ paddingLeft: `${depth * 12 + 4}px` }}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform duration-150", open && "rotate-90")}
        />
        <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono">{node.name}</span>
      </button>
      {open ? <TreeList nodes={node.children} depth={depth + 1} onOpen={onOpen} /> : null}
    </li>
  );
}

function TreeList({
  nodes,
  depth,
  onOpen,
}: {
  nodes: readonly FileTreeNode[];
  depth: number;
  onOpen?: (file: DiffFile) => void;
}) {
  return (
    <ul className="flex flex-col">
      {nodes.map((node) =>
        node.kind === "folder" ? (
          <FolderRow key={node.path} node={node} depth={depth} onOpen={onOpen} />
        ) : (
          <FileRow
            key={node.file.path}
            file={node.file}
            name={node.name}
            depth={depth}
            onOpen={onOpen}
          />
        ),
      )}
    </ul>
  );
}

/** A changed-files tree with its totals (SP-14). */
export function FileTreeView({
  files,
  onOpen,
}: {
  files: readonly DiffFile[];
  onOpen?: (file: DiffFile) => void;
}) {
  const tree = useMemo(() => fileTree(files), [files]);
  return <TreeList nodes={tree} depth={0} onOpen={onOpen} />;
}

/**
 * The Files tab of a build node (SP-14, SP-16, SP-17): its changes against the start point as a
 * folder tree. Refetches when the thread's activity time moves.
 */
export function FilesPanel({
  threadId,
  activityAt,
  owns,
  onOpen,
}: {
  threadId: string;
  activityAt: number | undefined;
  /** The plan node's owned paths; files outside them are marked. */
  owns: readonly string[] | null | undefined;
  onOpen?: (file: DiffFile) => void;
}) {
  const diff = useThreadDiff({ threadId, activityAt });
  const files = useMemo(
    () => (diff.data === undefined ? [] : parseDiff(diff.data, owns)),
    [diff.data, owns],
  );
  if (diff.data === undefined) {
    return diff.isError ? (
      <div className="flex flex-col items-start gap-1 px-2 text-xs">
        <p role="alert" className="text-destructive">
          Couldn't load the changes: {errorMessage(diff.error)}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => diff.refetch()}>
          Retry
        </Button>
      </div>
    ) : (
      <p className="px-2 text-xs text-muted-foreground">Loading…</p>
    );
  }
  if (files.length === 0)
    return <p className="px-2 text-xs text-muted-foreground">No changes yet</p>;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex items-baseline justify-between gap-2 px-2 text-xs text-muted-foreground">
        <span>
          {files.length} {files.length === 1 ? "file" : "files"} changed
        </span>
        <span className="font-mono tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>{" "}
          <span className="text-red-600 dark:text-red-400">−{removed}</span>
        </span>
      </p>
      <FileTreeView files={files} onOpen={onOpen} />
    </div>
  );
}

/**
 * The Files tab for any thread: a build node lists its own changes. Heads and Discuss threads
 * list their children's (SP-15), which lands with the head slice.
 */
export function ThreadFilesPane({
  threadId,
  node,
  onOpen,
}: {
  threadId: string;
  node: GraphNode | undefined;
  onOpen?: (file: DiffFile) => void;
}) {
  const stats = useThreadStats({ threadId, activityAt: node?.lastActivityAt });
  if (node?.mode !== "build") {
    return (
      <p className="px-2 text-xs text-muted-foreground">This thread doesn't change files itself.</p>
    );
  }
  return (
    <FilesPanel
      threadId={threadId}
      activityAt={node.lastActivityAt}
      owns={stats.data?.owns}
      onOpen={onOpen}
    />
  );
}
