import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { tagAndTitle } from "@/features/threads/node-tag";
import type { PendingPlanView, PlanDependencyView } from "@pi-canopy/shared/plans/plan-view";
import type { PlanDependency } from "@pi-canopy/shared/plans/plan";
import { ThreadModeSchema } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { LaunchButton } from "./launch-button";
import { branchCount, dependencyLabel, type NamedThread, PlanSizeNote } from "./plan-card";
import {
  type BranchDraft,
  checkDraft,
  draftFromBranches,
  isDirty,
  newBranch,
  removeBranch,
  sameDependency,
  toggleDependency,
} from "./plan-draft";
import { useUpdatePlan } from "./plan-queries";

/** A thread a branch can wait on: a live thread in the plan's root. */
export type DependencyThread = NamedThread & Partial<Pick<ThreadSummary, "shortId">>;

type Option = { readonly dep: PlanDependency; readonly label: string; readonly deleted?: boolean };

/**
 * The options of one branch's dependency list: only the dependencies it already has, so they can
 * be unticked (FR-P6). New plans order work by nesting, so the editor never adds one. A thread the
 * plan names that is no longer live is marked so.
 */
function dependencyOptions(
  initial: readonly PlanDependency[],
  drafts: readonly BranchDraft[],
  threads: readonly DependencyThread[],
  saved: readonly PlanDependencyView[],
): Option[] {
  return initial.flatMap((dep): Option[] => {
    if (dep.kind === "branch") {
      const other = drafts.find((draft) => draft.key === dep.key);
      // A removed branch's dependency is gone with it.
      if (other === undefined) return [];
      return [{ dep, label: other.title.trim() || `Branch ${drafts.indexOf(other) + 1}` }];
    }
    const live = threads.find((thread) => thread.id === dep.threadId);
    if (live !== undefined) return [{ dep, label: tagAndTitle(live) }];
    const view = saved.find((other) => other.kind === "thread" && sameDependency(dep, other));
    const label = view === undefined ? "Unknown thread" : dependencyLabel(view, []);
    return [{ dep, label, deleted: true }];
  });
}

function optionId(dep: PlanDependency): string {
  return dep.kind === "branch" ? `branch-${dep.key}` : `thread-${dep.threadId}`;
}

function BranchEditor({
  index,
  branch,
  initial,
  drafts,
  threads,
  saved,
  onChange,
  onRemove,
}: {
  index: number;
  branch: BranchDraft;
  /** The dependencies the branch had when the editor opened; the list never grows past them. */
  initial: readonly PlanDependency[];
  drafts: readonly BranchDraft[];
  threads: readonly DependencyThread[];
  saved: readonly PlanDependencyView[];
  onChange: (branch: BranchDraft) => void;
  onRemove?: () => void;
}) {
  const id = useId();
  const options = dependencyOptions(initial, drafts, threads, saved);
  return (
    <FieldSet
      aria-labelledby={`${id}-legend`}
      className="border-t pt-4 first:border-t-0 first:pt-0"
    >
      <div className="flex items-center justify-between gap-2">
        <FieldLegend id={`${id}-legend`} variant="label">
          Branch {index + 1}
        </FieldLegend>
        {onRemove === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            aria-label={`Remove branch ${index + 1}`}
            onClick={onRemove}
          >
            <Trash2Icon data-icon="inline-start" />
            Remove
          </Button>
        )}
      </div>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
          <Input
            id={`${id}-title`}
            value={branch.title}
            maxLength={200}
            onChange={(event) => onChange({ ...branch, title: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-brief`}>Brief</FieldLabel>
          <Textarea
            id={`${id}-brief`}
            value={branch.brief}
            rows={4}
            className="max-h-64"
            onChange={(event) => onChange({ ...branch, brief: event.target.value })}
          />
          <FieldDescription>Markdown. Sent as the branch's first message.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel id={`${id}-mode`}>Mode</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            aria-labelledby={`${id}-mode`}
            value={branch.mode}
            onValueChange={(value) => {
              const mode = ThreadModeSchema.safeParse(value);
              if (mode.success) onChange({ ...branch, mode: mode.data });
            }}
          >
            <ToggleGroupItem value="discuss">Discuss</ToggleGroupItem>
            <ToggleGroupItem value="build">Build</ToggleGroupItem>
          </ToggleGroup>
        </Field>
        {branch.mode === "build" ? (
          <Field>
            <FieldLabel htmlFor={`${id}-owns`}>Owns</FieldLabel>
            <Textarea
              id={`${id}-owns`}
              value={branch.ownsText}
              rows={2}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="packages/web/src/features/graph"
              className="max-h-40 font-mono text-xs"
              onChange={(event) => onChange({ ...branch, ownsText: event.target.value })}
            />
            <FieldDescription>
              Files or folders this branch changes, one per line. Branches that run in parallel must
              own different paths.
            </FieldDescription>
          </Field>
        ) : null}
        {options.length === 0 ? null : (
          // A fieldset's min-inline-size is min-content, so long labels would widen the card.
          <FieldSet className="min-w-0">
            <FieldLegend variant="label">Starts after</FieldLegend>
            <FieldDescription>
              Kept from the stored plan. Untick to drop one; to order new work, nest it under the
              node it waits for.
            </FieldDescription>
            {/* No overscroll-contain: a short list would keep the swipe from the page. */}
            <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
              {options.map((option) => {
                const checkboxId = `${id}-${optionId(option.dep)}`;
                return (
                  <Field key={checkboxId} orientation="horizontal">
                    <Checkbox
                      id={checkboxId}
                      checked={branch.dependsOn.some((dep) => sameDependency(dep, option.dep))}
                      onCheckedChange={(checked) =>
                        onChange(toggleDependency(branch, option.dep, checked === true))
                      }
                    />
                    <FieldLabel htmlFor={checkboxId} className="min-w-0 font-normal">
                      <span className="truncate">{option.label}</span>
                      {option.deleted ? <span className="shrink-0">(not live)</span> : null}
                    </FieldLabel>
                  </Field>
                );
              })}
            </div>
          </FieldSet>
        )}
        <Field>
          <FieldLabel htmlFor={`${id}-tags`}>Tags</FieldLabel>
          <Input
            id={`${id}-tags`}
            value={branch.tagsText}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="web, api"
            onChange={(event) => onChange({ ...branch, tagsText: event.target.value })}
          />
          <FieldDescription>Separate tags with commas or spaces.</FieldDescription>
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}

/**
 * Edit plan (W12.2): every branch's title, brief, mode, owned paths and tags, plus add and
 * remove. Stored dependencies can only be unticked (thread-structure FR-P6). Save checks the draft with `PlanBranchesInputSchema` first and keeps the plan pending;
 * Cancel drops the draft. Launch stays disabled while the draft has unsaved changes.
 */
export function PlanEditor({
  plan,
  threads,
  onClose,
}: {
  plan: PendingPlanView;
  threads: readonly DependencyThread[];
  onClose: () => void;
}) {
  const [drafts, setDrafts] = useState(() => draftFromBranches(plan.branches));
  const [errors, setErrors] = useState<readonly string[]>([]);
  const update = useUpdatePlan(plan.id);
  const dirty = isDirty(drafts, plan.branches);
  const saved = plan.branches.flatMap((branch) => branch.dependsOn);
  const [initialDeps] = useState(
    () => new Map(drafts.map((draft) => [draft.key, draft.dependsOn] as const)),
  );

  function save() {
    const check = checkDraft(drafts);
    if (!check.ok) {
      setErrors(check.errors);
      return;
    }
    setErrors([]);
    update.mutate(check.branches, { onSuccess: onClose });
  }

  return (
    <form
      noValidate
      aria-label="Edit plan"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {drafts.map((branch, index) => (
        <BranchEditor
          key={branch.key}
          index={index}
          branch={branch}
          initial={initialDeps.get(branch.key) ?? []}
          drafts={drafts}
          threads={threads}
          saved={saved}
          onChange={(next) =>
            setDrafts(drafts.map((draft) => (draft.key === next.key ? next : draft)))
          }
          onRemove={
            drafts.length > 1 ? () => setDrafts(removeBranch(drafts, branch.key)) : undefined
          }
        />
      ))}
      <Button
        type="button"
        variant="outline"
        className="self-start"
        onClick={() => setDrafts([...drafts, newBranch(drafts)])}
      >
        <PlusIcon data-icon="inline-start" />
        Add branch
      </Button>
      <PlanSizeNote count={drafts.length} />
      {errors.length === 0 ? null : (
        <Alert variant="destructive">
          <AlertTitle>Fix the plan before saving</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button type="submit" disabled={!dirty || update.isPending}>
          {update.isPending ? <Spinner data-icon="inline-start" /> : null}
          Save
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <span className="ml-auto flex items-center gap-2">
          {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
          <LaunchButton plan={plan} disabled={dirty} />
        </span>
      </div>
      <p className="sr-only" aria-live="polite">
        {`${branchCount(drafts.length)} in the draft`}
      </p>
    </form>
  );
}
