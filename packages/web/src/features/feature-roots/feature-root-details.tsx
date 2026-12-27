import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import { featureMergeBlocker } from "@pi-canopy/shared/grow/feature-merge";
import { spendLine } from "@/features/feature-roots/spend-line";
import { Link } from "@tanstack/react-router";
import { CircleCheckIcon, GitBranchIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Markdown } from "@/features/chat/content/markdown";
import { useThreads } from "@/features/chat-list/queries";
import { useThreadPlans } from "@/features/sync/sync-provider";
import { apiErrorFiles, errorMessage } from "@/lib/api/errors";
import { ActionButton } from "./action-button";
import { CleanupButton } from "./cleanup-button";
import { GraftButton } from "./graft-button";
import type { FeatureRootActions } from "./queries";

/** A short label for the merge state, for the toolbar button and screen readers. */
export function mergeStateLabel(feature: FeatureView): string {
  switch (feature.mergeState) {
    case "none":
      return feature.isEmpty ? "No commits yet" : "Not merged";
    case "conflict":
      return "Merge conflict";
    case "merged":
      return feature.base === undefined ? "Merged" : `Merged into ${feature.base}`;
    default: {
      const exhaustive: never = feature.mergeState;
      return exhaustive;
    }
  }
}

/** The branch Graft into <base> targets, e.g. `main`; "base" when the server doesn't know it. */
function baseName(feature: FeatureView): string {
  return feature.base ?? "base";
}

/**
 * The body of the feature root bar (FR-I11, FR-M3, FR-M4): the feature branch, a link to the
 * session that started it, the merge state and its actions. `actions` comes from the parent so a result (the
 * branches cleanup kept) outlives a closed panel. `row` lays it out as one line from `sm` up (the
 * chat's strip), with the actions at the end and file lists or errors on their own lines below;
 * `stack` (the panel) puts each part on its own line.
 */
export function FeatureRootDetails({
  rootId,
  feature,
  actions,
  layout = "stack",
}: {
  /** The feature root, which is also its HEAD thread's id (spec §5.2). */
  rootId: string;
  feature: FeatureView;
  actions: FeatureRootActions;
  layout?: "stack" | "row";
}) {
  return (
    <div
      data-layout={layout}
      className="group/feature flex min-w-0 flex-col gap-3 text-sm data-[layout=row]:gap-2 data-[layout=row]:sm:flex-row data-[layout=row]:sm:flex-wrap data-[layout=row]:sm:items-center data-[layout=row]:sm:gap-x-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <GitBranchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">Feature branch </span>
          <code className="min-w-0 truncate font-mono text-xs" title={feature.branch}>
            {feature.branch}
          </code>
        </span>
        {feature.of === undefined ? null : <StarterLink starterId={feature.of} />}
      </div>
      <MergeStateBody rootId={rootId} feature={feature} actions={actions} />
      <TreeHealthNotes feature={feature} />
      <SpendNote feature={feature} />
    </div>
  );
}

/**
 * Tree workflow U4b: what tree upkeep found after a landing. A base conflict waits for tree done;
 * a cross-tree conflict is a warning that blocks nothing.
 */
function TreeHealthNotes({ feature }: { feature: FeatureView }) {
  const { baseConflict, crossTree = [] } = feature.health ?? {};
  if (baseConflict === undefined && crossTree.length === 0) return null;
  return (
    <>
      {baseConflict === undefined ? null : (
        <>
          <p>
            {baseConflict.base} changed and no longer merges cleanly into this tree (
            {fileCount(baseConflict.files.length)}). Tree done resolves it.
          </p>
          <FileList
            label={`Files conflicting with ${baseConflict.base}`}
            files={baseConflict.files}
          />
        </>
      )}
      {crossTree.map((other) => (
        <CrossTreeNote key={other.otherRootId} rootId={other.otherRootId} files={other.files} />
      ))}
    </>
  );
}

/** Tree workflow K10: the tree's spend, next to its launch estimate. Tracked only: nothing pauses. */
function SpendNote({ feature }: { feature: FeatureView }) {
  const { budget } = feature;
  if (budget === undefined) return null;
  return (
    <p className="text-muted-foreground">
      <span className="tabular-nums">Spend {spendLine(budget)}</span>
    </p>
  );
}

/** Another live tree whose branch conflicts with this one, linked by its title once known. */
function CrossTreeNote({ rootId, files }: { rootId: string; files: readonly string[] }) {
  const { data: threads } = useThreads(false);
  const title = threads?.find((thread) => thread.id === rootId)?.title ?? "Another tree";
  return (
    <>
      <p className="text-muted-foreground">
        <span dir="auto">{title}</span> changes the same lines ({fileCount(files.length)}).
        Whichever merges second resolves it.
      </p>
      <FileList label={`Files that conflict with ${title}`} files={files} />
    </>
  );
}

/** The session that started this one; nothing until the thread list names it. */
function StarterLink({ starterId }: { starterId: string }) {
  const { data: threads } = useThreads(false);
  const starter = threads?.find((thread) => thread.id === starterId);
  if (starter === undefined) return null;
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: starter.rootId, threadId: starter.id }}
      className="group/starter min-w-0 truncate rounded-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="text-muted-foreground">Started by: </span>
      {/* Only the title is underlined: it is the link's target, the label is not. */}
      <span
        dir="auto"
        className="text-primary underline decoration-primary/50 underline-offset-[3px] pointer-fine:group-hover/starter:decoration-primary"
      >
        {starter.title}
      </span>
    </Link>
  );
}

function MergeStateBody({
  rootId,
  feature,
  actions,
}: {
  rootId: string;
  feature: FeatureView;
  actions: FeatureRootActions;
}) {
  const { merge, pending } = actions;
  const mergeError = merge.isError ? <ErrorNote error={merge.error} /> : null;
  const mergeButton = (label: string) => (
    <GraftButton
      rootId={rootId}
      label={label}
      busy={merge.isPending}
      disabled={pending}
      onGraft={() => merge.mutate(feature.mergeState)}
    />
  );

  switch (feature.mergeState) {
    case "none": {
      const blocker = featureMergeBlocker(feature.progress);
      if (blocker !== undefined) {
        return (
          <p data-feature-waiting className="text-muted-foreground">
            {feature.isEmpty
              ? "No commits on this branch yet."
              : `Not merged into ${baseName(feature)}.`}{" "}
            Merge waits until every node is completed: {blocker}
          </p>
        );
      }
      // Nothing to graft, so no button, and no claim that the work is finished.
      if (feature.isEmpty) {
        return (
          <>
            <p className="text-muted-foreground">This branch has no commits yet.</p>
            {feature.lead === "head" && feature.doneSummary !== undefined ? (
              <HeadLedReady base={baseName(feature)} summary={feature.doneSummary} />
            ) : null}
          </>
        );
      }
      return (
        <>
          {feature.lead === "head" ? (
            <HeadLedReady base={baseName(feature)} summary={feature.doneSummary} />
          ) : (
            <p className="text-muted-foreground">
              Every node is completed. Not merged into {baseName(feature)} yet.
            </p>
          )}
          <GraftUnlessProposing rootId={rootId}>
            <Actions>{mergeButton(`Graft into ${baseName(feature)}`)}</Actions>
            {mergeError}
          </GraftUnlessProposing>
        </>
      );
    }
    case "conflict": {
      const files =
        feature.conflictFiles ??
        (merge.data?.result === "conflict" ? merge.data.files : undefined) ??
        [];
      return (
        <>
          <p>
            Merging into {baseName(feature)} stopped on a conflict
            {files.length === 0 ? "." : ` in ${fileCount(files.length)}:`}
          </p>
          <FileList label="Conflicting files" files={files} />
          <p className="text-muted-foreground">
            Base was left as it was. Fix the feature branch, then merge again.
          </p>
          <Actions>{mergeButton("Merge again")}</Actions>
          {mergeError}
        </>
      );
    }
    case "merged":
      return <MergedBody rootId={rootId} feature={feature} actions={actions} />;
    default: {
      const exhaustive: never = feature.mergeState;
      return exhaustive;
    }
  }
}

/**
 * Graft waits while the HEAD proposes more threads: grafting now would land the feature without
 * the work the proposal adds. Launch or Discard on the proposal brings Graft back.
 */
function GraftUnlessProposing({ rootId, children }: { rootId: string; children: ReactNode }) {
  const proposing = useThreadPlans(rootId).some((plan) => plan.state === "pending");
  if (!proposing) return children;
  return (
    <p data-feature-waiting className="text-muted-foreground">
      The HEAD proposed more threads. Launch or discard the proposal before you graft.
    </p>
  );
}

/**
 * Thread-structure FR-L4: every node of a HEAD-led feature is completed. The HEAD's summary shows
 * once it marked the feature done; you click Graft into <base> or ask the HEAD to merge.
 */
function HeadLedReady({ base, summary }: { base: string; summary: string | undefined }) {
  if (summary === undefined) {
    return (
      <p className="text-muted-foreground">
        Every node is completed. Graft into {base} here, or ask the HEAD to merge.
      </p>
    );
  }
  return (
    <>
      <p className="font-medium">The HEAD marked the feature done.</p>
      <div data-feature-summary dir="auto">
        <Markdown text={summary} />
      </div>
    </>
  );
}

function MergedBody({
  rootId,
  feature,
  actions: { cleanup, pending },
}: {
  rootId: string;
  feature: FeatureView;
  actions: FeatureRootActions;
}) {
  const error = cleanup.isError ? <ErrorNote error={cleanup.error} /> : null;
  const merged = `Merged into ${baseName(feature)}`;
  // The result names the branches cleanup kept; the root only says it is done.
  const result = cleanup.data;
  if (result !== undefined) {
    if (result.cleanup === "kept") {
      return <MergedLine>{merged}. Worktrees and branches kept.</MergedLine>;
    }
    const kept = result.unmergedBranches;
    return (
      <>
        <MergedLine role="status">
          {merged} and cleaned up: removed {worktreeCount(result.removedWorktrees.length)}, deleted{" "}
          {branchCount(result.deletedBranches.length)}.
        </MergedLine>
        {kept.length === 0 ? null : (
          <>
            <p>Kept {branchCount(kept.length)} not merged into base:</p>
            <FileList label="Kept branches" files={kept} />
          </>
        )}
      </>
    );
  }

  switch (feature.cleanup) {
    case "offered":
      return (
        <>
          <MergedLine>
            {merged}. Clean up removes the feature's worktrees and merged branches.
          </MergedLine>
          <Actions>
            <CleanupButton
              rootId={rootId}
              busy={cleanup.isPending && cleanup.variables === false}
              disabled={pending}
              onCleanup={() => cleanup.mutate(false)}
            />
            <ActionButton
              label="Keep"
              variant="outline"
              busy={cleanup.isPending && cleanup.variables === true}
              disabled={pending}
              onClick={() => cleanup.mutate(true)}
            />
          </Actions>
          {error}
        </>
      );
    case "done":
      return <MergedLine>{merged} and cleaned up.</MergedLine>;
    case "kept":
      return <MergedLine>{merged}. Worktrees and branches kept.</MergedLine>;
    case undefined:
      return <MergedLine>{merged}.</MergedLine>;
    default: {
      const exhaustive: never = feature.cleanup;
      return exhaustive;
    }
  }
}

/** A merged state's sentence behind a check in the Done colour, so a merged feature reads at a glance. */
function MergedLine({ role, children }: { role?: "status"; children: ReactNode }) {
  return (
    <p role={role} data-feature-merged className="flex min-w-0 items-start gap-1.5">
      <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-status-done" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** The buttons; in the `row` layout they sit at the line's end. */
function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-2 group-data-[layout=row]/feature:sm:ml-auto">
      {children}
    </div>
  );
}

/** A refused merge or cleanup: the server's message, then the files its 409 names (F42). */
export function ErrorNote({ error }: { error: unknown }) {
  return (
    <Alert
      variant="destructive"
      role="alert"
      className="group-data-[layout=row]/feature:basis-full"
    >
      <AlertDescription className="flex min-w-0 flex-col gap-2 break-words">
        <p>{errorMessage(error)}</p>
        <FileList label="Files" files={apiErrorFiles(error)} />
      </AlertDescription>
    </Alert>
  );
}

export function FileList({ label, files }: { label: string; files: readonly string[] }) {
  if (files.length === 0) return null;
  return (
    <ul
      aria-label={label}
      className="flex max-h-40 basis-full flex-col gap-0.5 overflow-y-auto rounded-md bg-muted px-3 py-2 font-mono text-xs"
    >
      {files.map((file) => (
        <li key={file} className="break-all">
          {file}
        </li>
      ))}
    </ul>
  );
}

function fileCount(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

function worktreeCount(count: number): string {
  return count === 1 ? "1 worktree" : `${count} worktrees`;
}

function branchCount(count: number): string {
  return count === 1 ? "1 branch" : `${count} branches`;
}
