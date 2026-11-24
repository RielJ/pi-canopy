import type { FeatureRootView } from "@pi-canopy/shared/api/views";
import { Link } from "@tanstack/react-router";
import { GitBranchIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useThreads } from "@/features/chat-list/queries";
import { apiErrorFiles, errorMessage } from "@/lib/api/errors";
import type { FeatureRootActions } from "./queries";

/** A short label for the merge state, for the toolbar button and screen readers. */
export function mergeStateLabel(feature: FeatureRootView): string {
  switch (feature.mergeState) {
    case "none":
      return "Not merged";
    case "conflict":
      return "Merge conflict";
    case "merged":
      return "Merged";
    default: {
      const exhaustive: never = feature.mergeState;
      return exhaustive;
    }
  }
}

/**
 * The body of the feature root bar (FR-I11, FR-M3, FR-M4): the feature branch, a link back to its
 * driver, the merge state and its actions. `actions` comes from the parent so a result (the
 * branches cleanup kept) outlives a closed panel.
 */
export function FeatureRootDetails({
  feature,
  actions,
}: {
  feature: FeatureRootView;
  actions: FeatureRootActions;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <GitBranchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">Feature branch </span>
          <code className="min-w-0 truncate font-mono text-xs" title={feature.branch}>
            {feature.branch}
          </code>
        </span>
        <DriverLink driverId={feature.of} />
      </div>
      <MergeStateBody feature={feature} actions={actions} />
    </div>
  );
}

/** The driver thread that owns the feature; plain text until the thread list names its root. */
function DriverLink({ driverId }: { driverId: string }) {
  const { data: threads } = useThreads(false);
  const driver = threads?.find((thread) => thread.id === driverId);
  if (driver === undefined) return null;
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: driver.rootId, threadId: driver.id }}
      className="min-w-0 truncate rounded-xs text-primary underline decoration-primary/50 underline-offset-[3px] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-fine:hover:decoration-primary"
    >
      <span className="text-muted-foreground">Driver: </span>
      <span dir="auto">{driver.title}</span>
    </Link>
  );
}

function MergeStateBody({
  feature,
  actions,
}: {
  feature: FeatureRootView;
  actions: FeatureRootActions;
}) {
  const { merge, pending } = actions;
  const mergeError = merge.isError ? <ErrorNote error={merge.error} /> : null;
  const mergeButton = (label: string) => (
    <ActionButton
      label={label}
      busy={merge.isPending}
      disabled={pending}
      onClick={() => merge.mutate(feature.mergeState)}
    />
  );

  switch (feature.mergeState) {
    case "none":
      return (
        <>
          <p className="text-muted-foreground">Not merged into base yet.</p>
          <div className="flex flex-wrap gap-2">{mergeButton("Merge into base")}</div>
          {mergeError}
        </>
      );
    case "conflict": {
      const files =
        feature.conflictFiles ??
        (merge.data?.result === "conflict" ? merge.data.files : undefined) ??
        [];
      return (
        <>
          <p>
            Merge into base stopped on a conflict
            {files.length === 0 ? "." : ` in ${fileCount(files.length)}:`}
          </p>
          <FileList label="Conflicting files" files={files} />
          <p className="text-muted-foreground">
            Base was left as it was. Fix the feature branch, then merge again.
          </p>
          <div className="flex flex-wrap gap-2">{mergeButton("Merge again")}</div>
          {mergeError}
        </>
      );
    }
    case "merged":
      return <MergedBody feature={feature} actions={actions} />;
    default: {
      const exhaustive: never = feature.mergeState;
      return exhaustive;
    }
  }
}

function MergedBody({
  feature,
  actions: { cleanup, pending },
}: {
  feature: FeatureRootView;
  actions: FeatureRootActions;
}) {
  const error = cleanup.isError ? <ErrorNote error={cleanup.error} /> : null;
  // The result names the branches cleanup kept; the root only says it is done.
  const result = cleanup.data;
  if (result !== undefined) {
    if (result.cleanup === "kept") return <p>Merged into base. Worktrees and branches kept.</p>;
    const kept = result.unmergedBranches;
    return (
      <>
        <p role="status">
          Merged into base and cleaned up: removed {worktreeCount(result.removedWorktrees.length)},
          deleted {branchCount(result.deletedBranches.length)}.
        </p>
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
          <p>Merged into base. Clean up removes the feature's worktrees and merged branches.</p>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              label="Clean up"
              busy={cleanup.isPending && cleanup.variables === false}
              disabled={pending}
              onClick={() => cleanup.mutate(false)}
            />
            <ActionButton
              label="Keep"
              variant="outline"
              busy={cleanup.isPending && cleanup.variables === true}
              disabled={pending}
              onClick={() => cleanup.mutate(true)}
            />
          </div>
          {error}
        </>
      );
    case "done":
      return <p>Merged into base and cleaned up.</p>;
    case "kept":
      return <p>Merged into base. Worktrees and branches kept.</p>;
    case undefined:
      return <p>Merged into base.</p>;
    default: {
      const exhaustive: never = feature.cleanup;
      return exhaustive;
    }
  }
}

function ActionButton({
  label,
  busy,
  disabled,
  variant = "default",
  onClick,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  variant?: "default" | "outline";
  onClick(): void;
}) {
  return (
    <Button
      type="button"
      size="lg"
      variant={variant}
      disabled={disabled}
      aria-busy={busy || undefined}
      className="pointer-coarse:h-10"
      onClick={onClick}
    >
      {busy ? <Spinner data-icon="inline-start" /> : null}
      {label}
    </Button>
  );
}

/** A refused merge or cleanup: the server's message, then the files its 409 names (F42). */
function ErrorNote({ error }: { error: unknown }) {
  return (
    <Alert variant="destructive" role="alert">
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
      className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md bg-muted px-3 py-2 font-mono text-xs"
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
