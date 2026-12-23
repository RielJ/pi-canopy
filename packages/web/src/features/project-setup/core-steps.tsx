import { SettingsSection } from "@/features/settings/settings-section";
import type { ProjectSetupView } from "@pi-canopy/shared/project-setup/project-setup";
import { useState } from "react";
import { pendingOn, ProposalCard } from "./agent/proposal-card";
import { ChecksFields } from "./checks-fields";
import type { SetupChange } from "./queries";
import { checksDraft, checksOf, worktreeDraft, worktreeOf } from "./setup-draft";
import { WorktreeFields } from "./worktree-fields";

interface StepProps {
  projectId: string;
  view: ProjectSetupView;
  formId: string;
  onSave: (change: SetupChange) => void;
}

export function ChecksStep({ projectId, view, formId, onSave }: StepProps) {
  const [draft, setDraft] = useState(() => checksDraft(view));
  return (
    <SettingsSection
      title="Checks"
      description="The commands that check this project. Every node is told them."
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSave({ checks: checksOf(draft) });
        }}
      >
        <ChecksFields
          view={view}
          draft={draft}
          onChange={setDraft}
          note={(field) =>
            pendingOn(view, "checks", field).map((one) => (
              <ProposalCard
                key={one.id}
                projectId={projectId}
                proposal={one}
                onAccepted={() => setDraft((now) => ({ ...now, [field]: one.to }))}
              />
            ))
          }
        />
      </form>
    </SettingsSection>
  );
}

export function WorktreeStep({ projectId, view, formId, onSave }: StepProps) {
  const [draft, setDraft] = useState(() => worktreeDraft(view));
  return (
    <SettingsSection
      title="Worktree setup"
      description="What Canopy does in a new worktree before a node works there."
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSave({ worktree: worktreeOf(draft) });
        }}
      >
        <WorktreeFields
          view={view}
          draft={draft}
          onChange={setDraft}
          note={(field) =>
            pendingOn(view, "worktree", field).map((one) => (
              <ProposalCard
                key={one.id}
                projectId={projectId}
                proposal={one}
                onAccepted={() =>
                  setDraft((now) =>
                    field === "install"
                      ? { ...now, install: one.to }
                      : { ...now, copyFiles: [...new Set([...now.copyFiles, one.to])] },
                  )
                }
              />
            ))
          }
        />
      </form>
    </SettingsSection>
  );
}
