import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { GraphSync } from "@/features/sync/graph-store";
import { statusTone } from "@/features/threads/status-chip";
import { errorMessage } from "@/lib/api/errors";
import { useMediaQuery } from "@/lib/use-media-query";
import type { ChangesQuery, ChangesTurn } from "@pi-canopy/shared/changes/changes";
import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import { ChevronLeftIcon, ChevronRightIcon, FolderTreeIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import {
  countLines,
  filesInListOrder,
  numberedLines,
  recordingNote,
  scopeOfValue,
  scopeValue,
  splitPath,
  stepNode,
  turnsOfAll,
} from "./changes-model";
import type { ChangesView } from "./changes-route";
import { CommentsBar } from "./comments/comments-bar";
import { byTarget, commentCount, hasLines } from "./comments/comments-model";
import { CommentsTab } from "./comments/comments-tab";
import { useCommenting } from "./comments/use-commenting";
import { FileDiff } from "./file-diff";
import { Counts, FileList, isSameFile, TreeFileList, type NodeFile } from "./file-list";
import { fileCount, NodePicker } from "./node-picker";
import { useNodeChanges, useTreeChanges } from "./queries";
import { ReviewGate, ReviewProblem } from "./review/review-gate";
import { useReview } from "./review/use-review";

/** Room for the file list and a side-by-side diff. */
const WIDE_QUERY = "(min-width: 1024px)";

const RECORDED_LABEL = {
  full: "",
  partly: " · partly recorded",
  not: " · not recorded",
} as const satisfies Record<ChangesTurn["recorded"], string>;

/** Narrows the view to one turn or one commit. */
function ScopeSelect({
  scope,
  turns,
  commits,
  onChange,
}: {
  scope: ChangesQuery;
  turns: readonly ChangesTurn[];
  commits: readonly string[];
  onChange: (scope: ChangesQuery) => void;
}) {
  return (
    <Select value={scopeValue(scope)} onValueChange={(value) => onChange(scopeOfValue(value))}>
      <SelectTrigger aria-label="Turn or commit" className="w-full pointer-coarse:h-11">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All turns</SelectItem>
        {turns.map(({ turn, recorded }) => (
          <SelectItem key={turn} value={`turn:${turn}`}>
            Turn {turn}
            {RECORDED_LABEL[recorded]}
          </SelectItem>
        ))}
        {commits.map((commit) => (
          <SelectItem key={commit} value={`commit:${commit}`}>
            Commit {commit.slice(0, 7)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="p-4 text-sm text-muted-foreground">{children}</p>;
}

/** On a phone: the file on screen, its place in the list, and the steps to its neighbours. */
function FileBar({
  files,
  current,
  onSelect,
  isListOpen,
  onListOpenChange,
  children,
}: {
  files: readonly NodeFile[];
  current: NodeFile;
  onSelect: (file: NodeFile) => void;
  isListOpen: boolean;
  onListOpenChange: (open: boolean) => void;
  /** The scope control and the file list, in the sheet behind the file's name. */
  children: ReactNode;
}) {
  const at = files.findIndex((each) => isSameFile(current, each));
  const step = (to: number, label: string, icon: ReactNode) => {
    const file = files[to];
    return (
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="shrink-0 pointer-coarse:size-11"
        aria-label={label}
        disabled={file === undefined}
        onClick={() => (file === undefined ? undefined : onSelect(file))}
      >
        {icon}
      </Button>
    );
  };
  return (
    <div className="flex items-center gap-2 border-b px-3 py-2">
      <Button
        type="button"
        variant="outline"
        className="min-w-0 flex-1 justify-start font-mono font-normal pointer-coarse:h-11"
        onClick={() => onListOpenChange(true)}
      >
        <FolderTreeIcon aria-hidden />
        <span className="sr-only">Files: </span>
        <span className="truncate">{splitPath(current.file.path).name}</span>
      </Button>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {at + 1} of {files.length}
      </span>
      {step(at - 1, "Previous file", <ChevronLeftIcon aria-hidden />)}
      {step(at + 1, "Next file", <ChevronRightIcon aria-hidden />)}
      <Sheet open={isListOpen} onOpenChange={onListOpenChange}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-xl pb-[env(safe-area-inset-bottom,0px)] [&_[data-slot=sheet-close]]:size-11"
        >
          <SheetHeader className="pr-14">
            <SheetTitle>Changed files</SheetTitle>
            <SheetDescription className="sr-only">
              Pick a file, or narrow to one turn or commit
            </SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-3 px-4 pb-4">{children}</div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement && target.closest("input, textarea, [contenteditable]") !== null
  );
}

/**
 * What a node changed, or a HEAD's whole subtree by node (pi-kit RV-1 to RV-3), over the whole
 * page. It reads the recorded turns, so it is the same while the node runs, after it is done and
 * after its work landed.
 */
export function ChangesDialog({
  threadId,
  title,
  graph,
  view: { nodeId, scope },
  onShow,
  onClose,
}: {
  threadId: string;
  title: string;
  graph: GraphSync;
  view: ChangesView;
  onShow: (view: ChangesView) => void;
  onClose: () => void;
}) {
  const isWide = useMediaQuery(WIDE_QUERY);
  const isTree = useHasNodesBelow(graph, threadId);
  const treeActivityAt = useStore(graph.store, ({ nodes }) =>
    Math.max(0, ...[...nodes.values()].map(({ lastActivityAt }) => lastActivityAt)),
  );
  const treeProgress = useStore(graph.store, ({ nodes }) => {
    const done = [...nodes.values()].filter(({ status }) => statusTone(status) === "done").length;
    return `${nodes.get(threadId)?.reviewState ?? "none"}:${done}`;
  });
  const loaded = useStore(graph.store, (state) => state.loaded);
  // A session that builds alone has no tree to list, but it is reviewed and merged like one.
  const isReviewed = useStore(
    graph.store,
    ({ nodes }) => nodes.get(threadId)?.reviewState !== undefined,
  );
  const shownId = nodeId ?? (isTree ? undefined : threadId);
  const shownNode = useStore(graph.store, ({ nodes }) =>
    shownId === undefined ? undefined : nodes.get(shownId),
  );
  const one = useNodeChanges({
    threadId: loaded ? shownId : undefined,
    scope,
    activityAt: shownNode?.lastActivityAt,
    isRunning: shownNode !== undefined && statusTone(shownNode.status) === "running",
  });
  const tree = useTreeChanges({
    threadId,
    turn: shownId === undefined ? scope.turn : undefined,
    activityAt: treeActivityAt,
    progress: treeProgress,
    enabled: loaded && (isTree || isReviewed),
  });
  const review = useReview({
    rootId: threadId,
    view: tree.data?.review ?? undefined,
    activityAt: treeActivityAt,
    onGrafted: onClose,
  });
  const treeNodes = tree.data?.nodes;
  const pickable = useMemo(
    () => (treeNodes ?? []).filter(({ turns }) => turns.length > 0),
    [treeNodes],
  );

  const files = useMemo(
    (): NodeFile[] =>
      shownId === undefined
        ? (treeNodes ?? []).flatMap((node) =>
            filesInListOrder(node.files).map((file) => ({ nodeId: node.threadId, file })),
          )
        : filesInListOrder(one.data?.files ?? []).map((file) => ({ nodeId: shownId, file })),
    [shownId, treeNodes, one.data],
  );
  const [picked, setPicked] = useState<NodeFile>();
  const [isListOpen, setIsListOpen] = useState(false);
  const pickFromList = (file: NodeFile) => {
    setPicked(file);
    setIsListOpen(false);
  };
  // By name, so a refetch keeps the file on screen; the first file when that one is gone.
  const current =
    (picked === undefined ? undefined : files.find((each) => isSameFile(picked, each))) ?? files[0];
  const main = useRef<HTMLDivElement>(null);
  const currentKey = current === undefined ? "" : `${current.nodeId}:${current.file.path}`;
  useEffect(() => {
    if (main.current !== null) main.current.scrollTop = 0;
  }, [currentKey]);

  const showNode = (id: string | undefined) => onShow({ nodeId: id, scope: {} });
  const nodes = useStore(graph.store, (state) => state.nodes);
  const targets = useMemo(
    () =>
      isTree
        ? pickable.map(({ threadId: id, title: name }) => ({ id, title: name }))
        : [{ id: threadId, title }],
    [isTree, pickable, threadId, title],
  );
  const [tab, setTab] = useState<"changes" | "comments">("changes");
  const { draft, comments, ofFile, sheet } = useCommenting({
    threadId,
    treeNodes: treeNodes ?? [],
    targets,
    isWide,
  });
  const commentsOn = (path: string) => comments.filter((each) => each.path === path).length;
  const showComment = (comment: DraftReviewComment) => {
    const inPath = files.filter(({ file }) => file.path === comment.path);
    const file =
      inPath.find((each) =>
        each.file.hunks.some((hunk) => hasLines(numberedLines(hunk), comment)),
      ) ?? inPath[0];
    if (file !== undefined) setPicked(file);
    setTab("changes");
  };
  const send = () =>
    draft.send.mutate(comments, {
      onSuccess: () => {
        const waiting = byTarget(comments).flatMap(([id]) => {
          const node = nodes.get(id);
          return node !== undefined && statusTone(node.status) === "running" ? [node.title] : [];
        });
        toast.success(
          `Sent ${commentCount(comments)}`,
          waiting.length === 0
            ? {}
            : { description: `Delivered when the turn ends: ${waiting.join(", ")}` },
        );
        onClose();
      },
    });
  const turns =
    shownId === undefined
      ? turnsOfAll(pickable).map((turn): ChangesTurn => ({ turn, recorded: "full" }))
      : (one.data?.turns ?? []);
  const query = shownId === undefined ? tree : one;
  const note = recordingNote({
    turns: shownId === undefined ? [] : turns,
    narrowedTo: scope.turn,
  });
  const isNarrowed = scope.turn !== undefined || scope.commit !== undefined;

  const list = (
    <>
      <ScopeSelect
        scope={scope}
        turns={turns}
        commits={shownId === undefined ? [] : (one.data?.commits ?? [])}
        onChange={(next) => onShow({ nodeId, scope: next })}
      />
      <nav aria-label="Changed files" className="flex min-h-0 flex-col">
        {shownId === undefined ? (
          <TreeFileList
            nodes={treeNodes ?? []}
            current={current}
            onSelect={pickFromList}
            commentsOn={commentsOn}
          />
        ) : (
          <FileList
            nodeId={shownId}
            files={one.data?.files ?? []}
            current={current}
            onSelect={pickFromList}
            commentsOn={commentsOn}
          />
        )}
      </nav>
    </>
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        showCloseButton={false}
        // The view itself, not its first button: the bracket keys work and no button looks picked.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.target instanceof HTMLElement) event.target.focus();
        }}
        // Esc in a comment closes the comment; its editor does that.
        onEscapeKeyDown={(event) => {
          if (isTyping(event.target)) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (!isTree || event.metaKey || event.ctrlKey || event.altKey) return;
          if ((event.key !== "[" && event.key !== "]") || isTyping(event.target)) return;
          event.preventDefault();
          const ids = pickable.map(({ threadId: id }) => id);
          showNode(stepNode({ ids, current: nodeId, step: event.key === "]" ? 1 : -1 }));
        }}
        className="inset-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-background p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] ring-0 sm:max-w-none"
      >
        <DialogDescription className="sr-only">
          The lines each turn changed, by file
        </DialogDescription>
        <header className="flex min-h-12 items-center gap-2 border-b px-3 lg:px-4">
          <DialogTitle className="min-w-0 truncate text-sm font-medium" title={title}>
            <span className="sr-only">Changes: </span>
            {title}
          </DialogTitle>
          {isTree ? (
            <>
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <NodePicker nodes={pickable} nodeId={nodeId} onPick={showNode} />
            </>
          ) : null}
          {files.length === 0 ? null : (
            <p className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground max-sm:hidden">
              {fileCount(files.map(({ file }) => file))}
              <Counts {...countLines(files.map(({ file }) => file))} />
            </p>
          )}
          <div className="-mr-1.5 ml-auto flex min-w-0 shrink-0 items-center gap-2">
            <ReviewGate review={review} />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close changes"
              title="Close (Esc)"
              className="shrink-0 pointer-coarse:size-11"
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        </header>
        <ReviewProblem review={review} />
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value === "comments" ? "comments" : "changes")}
          className="min-h-0 flex-1 gap-0"
        >
          <TabsList variant="line" className="mx-1.5 h-10 pointer-coarse:h-11 lg:mx-2.5">
            <TabsTrigger value="changes" className="flex-none px-2">
              Changes
            </TabsTrigger>
            <TabsTrigger value="comments" className="flex-none px-2">
              Comments
              {comments.length === 0 ? null : (
                <span className="text-xs text-primary tabular-nums">{comments.length}</span>
              )}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="changes" className="flex min-h-0 flex-1 flex-col border-t">
            {!isWide && current !== undefined ? (
              <FileBar
                files={files}
                current={current}
                onSelect={setPicked}
                isListOpen={isListOpen}
                onListOpenChange={setIsListOpen}
              >
                {list}
              </FileBar>
            ) : null}
            <div className="flex min-h-0 flex-1">
              {isWide ? (
                <aside className="flex w-72 shrink-0 flex-col gap-2 overflow-y-auto overscroll-contain border-r p-2">
                  {list}
                </aside>
              ) : null}
              <div
                ref={main}
                data-diff-scroll
                className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2 lg:p-4"
              >
                {note === undefined ? null : (
                  <p
                    role="note"
                    className="rounded-lg border px-3 py-2 text-sm text-muted-foreground"
                  >
                    {note}
                  </p>
                )}
                {current !== undefined ? (
                  <FileDiff
                    key={currentKey}
                    file={current.file}
                    isSplit={isWide}
                    {...ofFile(current.nodeId, current.file.path)}
                  />
                ) : query.isError ? (
                  <Notice>Couldn't load the changes: {errorMessage(query.error)}</Notice>
                ) : query.data === undefined ? (
                  <Notice>Loading…</Notice>
                ) : isNarrowed ? (
                  <div className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
                    <p>No files changed here.</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onShow({ nodeId, scope: {} })}
                    >
                      Show all turns
                    </Button>
                  </div>
                ) : (
                  <Notice>No changes recorded yet.</Notice>
                )}
              </div>
            </div>
          </TabsContent>
          <TabsContent
            value="comments"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t p-3 lg:p-4"
          >
            {draft.loadError === null ? (
              <CommentsTab
                comments={comments}
                nodes={targets}
                statusOf={(id) => nodes.get(id)?.status}
                draft={draft}
                onJump={showComment}
              />
            ) : (
              <Notice>Couldn't load the comments: {errorMessage(draft.loadError)}</Notice>
            )}
          </TabsContent>
        </Tabs>
        <CommentsBar comments={comments} draft={draft} onSend={send} />
        {sheet}
      </DialogContent>
    </Dialog>
  );
}

/** Whether the thread leads other nodes, so its Changes are its subtree's. */
export function useHasNodesBelow(graph: GraphSync, threadId: string): boolean {
  return useStore(graph.store, ({ nodes }) =>
    [...nodes.values()].some(({ parentId }) => parentId === threadId),
  );
}
