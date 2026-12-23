/** What project setup saves, in Settings (PS-6): the same fields over the same records. */
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { harnessRow } from "@/features/settings/harness-row";
import { useHarnesses } from "@/features/settings/queries";
import { SaveRow, TabStatus } from "@/features/settings/settings-form-status";
import { SettingsSection } from "@/features/settings/settings-section";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type {
  CheckCommands,
  ProjectSetupView,
  WorktreeSetup,
} from "@pi-canopy/shared/project-setup/project-setup";
import { useState, type ReactNode } from "react";
import { ChecksFields } from "./checks-fields";
import { HarnessPicker } from "./harness-picker";
import { useProjectSetup, usePutProjectSetup, type SetupChange } from "./queries";
import { checksOf, savedChecks, savedWorktree, worktreeOf } from "./setup-draft";
import { WorktreeFields } from "./worktree-fields";

export function DefaultHarnessSection({
  projectId,
  harness,
}: {
  projectId: string;
  harness: HarnessId;
}) {
  const harnesses = useHarnesses();
  const put = usePutProjectSetup(projectId);
  const [choice, setChoice] = useState<HarnessId>();
  const picked = choice ?? harness;
  const rows = harnesses.data?.harnesses.map(harnessRow);
  return (
    <SettingsSection
      title="Harness"
      description="The coding agent new trees in this project run on. A tree keeps the one it started with."
      action={
        rows?.some((row) => !row.usable) === true ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            disabled={harnesses.isFetching}
            onClick={() => void harnesses.refetch()}
          >
            {harnesses.isFetching ? <Spinner /> : null}
            Check again
          </Button>
        ) : undefined
      }
    >
      {rows === undefined ? (
        <TabStatus
          error={harnesses.isError ? harnesses.error : null}
          onRetry={() => void harnesses.refetch()}
        />
      ) : (
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            put.mutate({ defaultHarness: picked }, { onSuccess: () => setChoice(undefined) });
          }}
        >
          <HarnessPicker rows={rows} value={picked} onPick={setChoice} />
          {/* With a single harness there is nothing to change. */}
          {rows.length === 1 ? null : (
            <SaveRow
              dirty={picked !== harness}
              saving={put.isPending}
              error={put.error}
              label="Save harness"
            />
          )}
        </form>
      )}
    </SettingsSection>
  );
}

export function CheckCommandsSection({
  projectId,
  checks,
}: {
  projectId: string;
  checks: CheckCommands;
}) {
  return (
    <SettingsSection
      title="Check commands"
      description="The commands that check this project. Every node is told them."
    >
      <SetupForm
        key={JSON.stringify(checks)}
        projectId={projectId}
        start={savedChecks(checks)}
        changeOf={(draft) => ({ checks: checksOf(draft) })}
        label="Save check commands"
      >
        {(view, draft, onChange) => <ChecksFields view={view} draft={draft} onChange={onChange} />}
      </SetupForm>
    </SettingsSection>
  );
}

export function WorktreeSetupSection({
  projectId,
  worktree,
}: {
  projectId: string;
  worktree: WorktreeSetup;
}) {
  return (
    <SettingsSection
      title="Worktree setup"
      description="What Canopy does in a new worktree before a node works there."
    >
      <SetupForm
        key={JSON.stringify(worktree)}
        projectId={projectId}
        start={savedWorktree(worktree)}
        changeOf={(draft) => ({ worktree: worktreeOf(draft) })}
        label="Save worktree setup"
      >
        {(view, draft, onChange) => (
          <WorktreeFields view={view} draft={draft} onChange={onChange} />
        )}
      </SetupForm>
    </SettingsSection>
  );
}

/** A form over one part of the setup. The caller keys it on what is saved, so a save resets it. */
function SetupForm<Draft>({
  projectId,
  start,
  changeOf,
  label,
  children,
}: {
  projectId: string;
  start: Draft;
  changeOf: (draft: Draft) => SetupChange;
  label: string;
  children: (view: ProjectSetupView, draft: Draft, onChange: (draft: Draft) => void) => ReactNode;
}) {
  const setup = useProjectSetup(projectId);
  const put = usePutProjectSetup(projectId);
  const [draft, setDraft] = useState(start);
  if (setup.data === undefined) {
    return (
      <TabStatus error={setup.isError ? setup.error : null} onRetry={() => void setup.refetch()} />
    );
  }
  const change = changeOf(draft);
  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        put.mutate(change);
      }}
    >
      {children(setup.data, draft, setDraft)}
      <SaveRow
        dirty={JSON.stringify(change) !== JSON.stringify(changeOf(start))}
        saving={put.isPending}
        error={put.error}
        label={label}
      />
    </form>
  );
}
