import { SettingsSection } from "@/features/settings/settings-section";
import type { ProjectSetupView } from "@pi-canopy/shared/project-setup/project-setup";
import { useState } from "react";
import { ChecksFields } from "./checks-fields";
import type { SetupChange } from "./queries";
import { checksDraft, checksOf, worktreeDraft, worktreeOf } from "./setup-draft";
import { WorktreeFields } from "./worktree-fields";

interface StepProps {
  view: ProjectSetupView;
  formId: string;
  onSave: (change: SetupChange) => void;
}

export function ChecksStep({ view, formId, onSave }: StepProps) {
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
        <ChecksFields view={view} draft={draft} onChange={setDraft} />
      </form>
    </SettingsSection>
  );
}

export function WorktreeStep({ view, formId, onSave }: StepProps) {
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
        <WorktreeFields view={view} draft={draft} onChange={setDraft} />
      </form>
    </SettingsSection>
  );
}
