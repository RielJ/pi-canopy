import { Button } from "@/components/ui/button";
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
import { useThreadDiff } from "./queries";

const CHANGE_LABEL = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
} as const satisfies Record<FileChange, string>;

export const ROW =
  "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-small hover:bg-muted focus-visible:bg-muted focus-visible:outline-none pointer-coarse:h-10";

const INDENT_BASE = 4;
const INDENT_STEP = 16;

/** The left padding of a tree row at `depth`, shared with a head's node groups. */
export function indent(depth: number): { paddingLeft: string } {
  return { paddingLeft: `${INDENT_BASE + depth * INDENT_STEP}px` };
}

/** The chevron's slot; file rows keep it empty so their icons line up with sibling folders. */
export const CHEVRON_SLOT =
  "flex size-4 shrink-0 items-center justify-center text-muted-foreground";

function fileCount(node: FileTreeNode): number {
  return node.kind === "file" ? 1 : node.children.reduce((sum, child) => sum + fileCount(child), 0);
}

function Counts({ file }: { file: DiffFile }) {
  if (file.binary) return <span className="shrink-0 text-xs text-muted-foreground">binary</span>;
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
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
      <span aria-hidden className={CHEVRON_SLOT} />
      <FileIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          file.change === "deleted" && "text-muted-foreground line-through",
        )}
        title={label}
      >
        {name}
      </span>
      <span className="sr-only">{CHANGE_LABEL[file.change]}</span>
      <Counts file={file} />
    </>
  );
  const style = indent(depth);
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
        style={indent(depth)}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span aria-hidden className={CHEVRON_SLOT}>
          <ChevronRightIcon
            className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")}
          />
        </span>
        <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {open ? null : (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {fileCount(node)}
          </span>
        )}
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
    <ul className="relative flex flex-col">
      {depth > 0 ? (
        // A guide under the parent folder's chevron, so deep files show where they sit.
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 w-px bg-border"
          style={{ left: `${INDENT_BASE + (depth - 1) * INDENT_STEP + 8}px` }}
        />
      ) : null}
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
  depth = 0,
  onOpen,
}: {
  files: readonly DiffFile[];
  /** The indent of the top level, for a tree nested in a head's node group. */
  depth?: number;
  onOpen?: (file: DiffFile) => void;
}) {
  const tree = useMemo(() => fileTree(files), [files]);
  return <TreeList nodes={tree} depth={depth} onOpen={onOpen} />;
}

/**
 * The Files tab of a build node (SP-14, SP-16, SP-17): its changes against the start point as a
 * folder tree. Refetches when the thread's activity time moves.
 */
export function FilesPanel({
  threadId,
  activityAt,
  onOpen,
}: {
  threadId: string;
  activityAt: number | undefined;
  onOpen?: (file: DiffFile) => void;
}) {
  const diff = useThreadDiff({ threadId, activityAt });
  const files = useMemo(() => (diff.data === undefined ? [] : parseDiff(diff.data)), [diff.data]);
  if (diff.data === undefined) {
    return diff.isError ? (
      <div className="flex flex-col items-start gap-1 px-2 text-small">
        <p role="alert" className="text-destructive">
          Couldn't load the changes: {errorMessage(diff.error)}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => diff.refetch()}>
          Retry
        </Button>
      </div>
    ) : (
      <p className="px-2 text-small text-muted-foreground">Loading…</p>
    );
  }
  if (files.length === 0)
    return <p className="px-2 text-small text-muted-foreground">No changes yet</p>;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-baseline justify-between gap-2 px-2 text-small text-muted-foreground">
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
