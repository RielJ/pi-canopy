import { Markdown } from "@/features/chat/content/markdown";
import { ThreadStatusChip } from "@/features/threads/status-chip";
import { Badge } from "@/components/ui/badge";
import type {
  LaunchedPlanBranchView,
  PlanBranchView,
  PlanDependencyView,
  PlanView,
} from "@pi-canopy/shared/api/views";
import { Link, useParams } from "@tanstack/react-router";
import { ListTreeIcon } from "lucide-react";
import type { ReactNode } from "react";

/** "1 branch", "3 branches". */
export function branchCount(n: number): string {
  return `${n} ${n === 1 ? "branch" : "branches"}`;
}

/** The anchor W11.2's "Plan to review" row links to: `#plan-<planId>`. */
export function planAnchorId(planId: string): string {
  return `plan-${planId}`;
}

/** How a dependency reads on the card: another branch by title, or a thread by short id. */
export function dependencyLabel(
  dep: PlanDependencyView,
  branches: readonly Pick<PlanBranchView, "key" | "title">[],
): string {
  if (dep.kind === "branch") {
    return branches.find((branch) => branch.key === dep.key)?.title ?? dep.key;
  }
  if (dep.title === null || dep.shortId === null) return "deleted thread";
  return `#${dep.shortId} ${dep.title}`;
}

/** The section every state shares: the anchor, the frame and its heading line. */
function PlanFrame({
  plan,
  heading,
  children,
}: {
  plan: PlanView;
  heading: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      id={planAnchorId(plan.id)}
      aria-label="Plan"
      data-plan-state={plan.state}
      className="my-3 flex scroll-mt-24 flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <ListTreeIcon aria-hidden className="size-4 text-muted-foreground" />
        {heading}
      </div>
      {children}
    </section>
  );
}

function BranchMeta({
  branch,
  branches,
}: {
  branch: PlanBranchView;
  branches: readonly PlanBranchView[];
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Badge variant="secondary" className="capitalize">
        {branch.mode}
      </Badge>
      {branch.dependsOn.map((dep) => (
        <Badge
          key={dep.kind === "branch" ? dep.key : dep.threadId}
          variant="outline"
          className="max-w-64"
          title={
            dep.kind === "thread" && dep.title === null ? "This thread was deleted" : undefined
          }
        >
          <span className="truncate">After {dependencyLabel(dep, branches)}</span>
        </Badge>
      ))}
      {branch.tags.map((tag) => (
        <Badge key={tag} variant="outline" className="max-w-40">
          <span className="truncate">#{tag}</span>
        </Badge>
      ))}
    </div>
  );
}

/** A pending plan's branches: title, brief as Markdown, then mode, dependencies and tags. */
function BranchList({ branches }: { branches: readonly PlanBranchView[] }) {
  return (
    <ol className="flex flex-col gap-4">
      {branches.map((branch) => (
        <li
          key={branch.key}
          className="flex min-w-0 flex-col gap-1.5 border-t pt-3 first:border-t-0 first:pt-0"
        >
          <h4 className="text-sm font-semibold text-pretty break-words">{branch.title}</h4>
          <div className="text-sm">
            <Markdown text={branch.brief} />
          </div>
          <BranchMeta branch={branch} branches={branches} />
        </li>
      ))}
    </ol>
  );
}

function LaunchedBranch({ branch, rootId }: { branch: LaunchedPlanBranchView; rootId: string }) {
  if (branch.thread === null) {
    return (
      <li className="flex min-h-9 items-center justify-between gap-2 text-sm text-muted-foreground">
        <span className="truncate">{branch.title}</span>
        <span className="shrink-0 text-xs">Deleted</span>
      </li>
    );
  }
  return (
    <li>
      <Link
        from="/p/$projectId"
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ rootId, threadId: branch.thread.id }}
        className="flex min-h-9 items-center justify-between gap-2 rounded-md px-2 -mx-2 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="min-w-0 truncate">{branch.title}</span>
        <ThreadStatusChip status={branch.thread.status} className="shrink-0" />
      </Link>
    </li>
  );
}

/**
 * The plan card at its `propose_threads` tool call (W12.2–3). `actions` is the pending card's
 * action row, or the discarded card's Restore. `editor`, on a pending card, replaces the branch
 * list and the action row (Edit plan).
 */
export function PlanCard({
  plan,
  actions,
  editor,
}: {
  plan: PlanView;
  actions?: ReactNode;
  editor?: ReactNode;
}) {
  // A HEAD thread's id is its root's id (spec §5.2), the fallback outside a root route.
  const { rootId = plan.threadId } = useParams({ strict: false });
  const count = branchCount(plan.branches.length);
  switch (plan.state) {
    case "pending":
      return (
        <PlanFrame plan={plan} heading={editor === undefined ? `Plan · ${count}` : "Edit plan"}>
          {editor ?? (
            <>
              <BranchList branches={plan.branches} />
              {actions}
            </>
          )}
        </PlanFrame>
      );
    case "discarded":
      return (
        <PlanFrame
          plan={plan}
          heading={<span className="flex-1 text-muted-foreground">Plan discarded ({count})</span>}
        >
          {actions}
        </PlanFrame>
      );
    case "launched":
      return (
        <PlanFrame plan={plan} heading={`Launched ${count}`}>
          <ul className="flex flex-col">
            {plan.branches.map((branch) => (
              <LaunchedBranch key={branch.key} branch={branch} rootId={rootId} />
            ))}
          </ul>
        </PlanFrame>
      );
    default: {
      const exhaustive: never = plan;
      return exhaustive;
    }
  }
}
