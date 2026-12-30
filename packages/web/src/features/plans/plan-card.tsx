import { tagAndTitle } from "@/features/threads/node-tag";
import { ThreadStatusChip } from "@/features/threads/status-chip";
import { Badge } from "@/components/ui/badge";
import type {
  LaunchedPlanBranchView,
  PlanBranchView,
  PlanDependencyView,
  PlanView,
} from "@pi-canopy/shared/plans/plan-view";
import { planBranchParent, type PlanParent } from "@pi-canopy/shared/plans/plan";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";
import { Link } from "@tanstack/react-router";
import { ListTreeIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { BranchBrief } from "./branch-brief";
import { planSizeNote } from "./plan-draft";

/** "1 branch", "3 branches". */
export function branchCount(n: number): string {
  return `${n} ${n === 1 ? "branch" : "branches"}`;
}

/** The anchor W11.2's "Plan to review" row links to: `#plan-<planId>`. */
export function planAnchorId(planId: string): string {
  return `plan-${planId}`;
}

/** How a dependency reads on the card: another branch by title, or a thread by ID and title. */
export function dependencyLabel(
  dep: PlanDependencyView,
  branches: readonly Pick<PlanBranchView, "key" | "title">[],
  threads: readonly NamedThread[] = [],
): string {
  if (dep.kind === "branch") {
    return branches.find((branch) => branch.key === dep.key)?.title ?? dep.key;
  }
  if (dep.title === null || dep.shortId === null) return "deleted thread";
  const live = threads.find((thread) => thread.id === dep.threadId);
  return tagAndTitle({ ...live, shortId: dep.shortId, title: dep.title });
}

/** A thread the card can name by title: a parent or a dependency picked from the root. */
export type NamedThread = Pick<ThreadSummary, "id" | "title" | "nodeLabel" | "number">;

/**
 * Where a node is created (FR-I4): "HEAD", the parent thread's title, or the earlier node's
 * title. A thread parent's title is the one stored in the plan when it was proposed (F48), else
 * the one in `threads`. A thread the card cannot name (an old plan whose parent is not loaded or
 * is deleted) reads "another thread".
 */
export function parentLabel(
  parent: PlanParent,
  branches: readonly Pick<PlanBranchView, "key" | "title">[],
  threads: readonly NamedThread[],
): string {
  switch (parent.kind) {
    case "head":
      return "HEAD";
    case "thread":
      return (
        parent.title ??
        threads.find((thread) => thread.id === parent.threadId)?.title ??
        "another thread"
      );
    case "branch":
      return branches.find((branch) => branch.key === parent.key)?.title ?? parent.key;
    default: {
      const exhaustive: never = parent;
      return exhaustive;
    }
  }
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
      className="my-3 flex scroll-mt-24 flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground sm:p-4"
    >
      {/* h2 under the thread's h1; branch titles are h3 (axe heading-order). */}
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <ListTreeIcon aria-hidden className="size-4 text-muted-foreground" />
        {heading}
      </h2>
      {plan.after === undefined ? null : (
        // Multi-tree Grow FR-V4: this plan's tree waits for those trees to merge.
        <ul
          aria-label="Starts after"
          className="flex flex-col gap-0.5 text-xs text-muted-foreground"
        >
          {plan.after.map((after) => (
            <li key={after.planId} className="min-w-0 break-words">
              Starts after <span className="font-medium text-foreground">{after.title}</span>
            </li>
          ))}
        </ul>
      )}
      {children}
    </section>
  );
}

/** One labelled row of a node's setup: "Parent", "Skills", "Extensions". */
function SetupRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</dd>
    </>
  );
}

/** The node's parent, owned paths (thread-structure FR-P2), skills (run-first marked) and extensions (FR-I4). */
function BranchSetup({
  branch,
  branches,
  threads,
}: {
  branch: PlanBranchView;
  branches: readonly PlanBranchView[];
  threads: readonly NamedThread[];
}) {
  const skills = branch.skills ?? [];
  const runFirst = new Set(branch.runFirst ?? []);
  const extensions = branch.extensions ?? [];
  const owns = branch.owns ?? [];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-xs">
      <SetupRow label="Parent">
        <span className="min-w-0 break-words">
          {parentLabel(planBranchParent(branch), branches, threads)}
        </span>
      </SetupRow>
      {owns.length === 0 ? null : (
        <SetupRow label="Owns">
          {owns.map((path) => (
            <code key={path} className="min-w-0 font-mono break-all">
              {path}
            </code>
          ))}
        </SetupRow>
      )}
      {skills.length === 0 ? null : (
        <SetupRow label="Skills">
          {skills.map((skill) => (
            <Badge
              key={skill}
              variant={runFirst.has(skill) ? "default" : "outline"}
              className="max-w-full"
            >
              <span className="truncate">{skill}</span>
              {runFirst.has(skill) ? <span className="shrink-0">· run first</span> : null}
            </Badge>
          ))}
        </SetupRow>
      )}
      {extensions.length === 0 ? null : (
        <SetupRow label="Extensions">
          {extensions.map((extension) => (
            <Badge key={extension} variant="outline" className="max-w-full">
              <span className="truncate">{extension}</span>
            </Badge>
          ))}
        </SetupRow>
      )}
    </dl>
  );
}

function BranchMeta({
  branch,
  branches,
  threads,
}: {
  branch: PlanBranchView;
  branches: readonly PlanBranchView[];
  threads: readonly NamedThread[];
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
          <span className="truncate">After {dependencyLabel(dep, branches, threads)}</span>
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

/**
 * A pending plan's branches: title, brief as Markdown, then mode, dependencies and tags, then the
 * parent, skills and extensions.
 */
function BranchList({
  branches,
  threads,
}: {
  branches: readonly PlanBranchView[];
  threads: readonly NamedThread[];
}) {
  return (
    <ol className="flex flex-col gap-4">
      {branches.map((branch) => (
        <li
          key={branch.key}
          className="flex min-w-0 flex-col gap-1.5 border-t pt-3 first:border-t-0 first:pt-0"
        >
          <h3 className="text-sm font-medium text-pretty break-words">{branch.title}</h3>
          <BranchBrief brief={branch.brief} />
          <BranchMeta branch={branch} branches={branches} threads={threads} />
          <BranchSetup branch={branch} branches={branches} threads={threads} />
        </li>
      ))}
    </ol>
  );
}

function LaunchedBranch({ branch }: { branch: LaunchedPlanBranchView }) {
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
        params={{ rootId: branch.thread.rootId, threadId: branch.thread.id }}
        className="flex min-h-9 items-center justify-between gap-2 rounded-md px-2 -mx-2 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="min-w-0 truncate">{branch.title}</span>
        <ThreadStatusChip status={branch.thread.status} className="shrink-0" />
      </Link>
    </li>
  );
}

/**
 * W12.6: the recommendations a pending plan breaks. Nothing blocks: the user launches anyway or
 * sends them back with Replan. Renders nothing for a plan with none.
 */
export function PlanWarnings({ warnings }: { warnings: readonly string[] }) {
  if (warnings.length === 0) return null;
  return (
    <section
      aria-label="Plan warnings"
      className="flex flex-col gap-1.5 rounded-md border border-status-attention/40 bg-status-attention/5 p-3 text-xs"
    >
      <p className="flex items-center gap-1.5 font-medium">
        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-status-attention" />
        {warnings.length === 1
          ? "This plan breaks a recommendation"
          : `This plan breaks ${warnings.length} recommendations`}
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground text-pretty">
        {warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
      <p className="text-muted-foreground text-pretty">
        Launch anyway, or Replan to send these back to the agent for a new plan.
      </p>
    </section>
  );
}

/** Says a plan is bigger than we recommend; renders nothing for a plan within the size. */
export function PlanSizeNote({ count }: { count: number }) {
  const note = planSizeNote(count);
  if (note === undefined) return null;
  return (
    <p role="note" className="text-xs text-muted-foreground text-pretty">
      {note}
    </p>
  );
}

/**
 * The plan card at its `propose_threads` tool call (W12.2–3). `actions` is the pending card's
 * action row, or the discarded card's Restore. `editor`, on a pending card, replaces the branch
 * list and the action row (Edit plan). `threads` names a node's parent thread the plan stored no
 * title for; without either the parent reads "another thread".
 */
export function PlanCard({
  plan,
  actions,
  editor,
  threads = [],
}: {
  plan: PlanView;
  actions?: ReactNode;
  editor?: ReactNode;
  threads?: readonly NamedThread[];
}) {
  const count = branchCount(plan.branches.length);
  switch (plan.state) {
    case "pending":
      return (
        <PlanFrame plan={plan} heading={editor === undefined ? `Plan · ${count}` : "Edit plan"}>
          {editor ?? (
            <>
              <BranchList branches={plan.branches} threads={threads} />
              <PlanWarnings warnings={plan.warnings ?? []} />
              <PlanSizeNote count={plan.branches.length} />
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
              <LaunchedBranch key={branch.key} branch={branch} />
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
