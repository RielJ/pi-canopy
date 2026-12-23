import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ProjectSetupView } from "@pi-canopy/shared/project-setup/project-setup";
import { useId } from "react";
import { DetectedHint } from "./detected-hint";
import { CHECK_FIELDS, detectedValue, type CheckField, type ChecksDraft } from "./setup-draft";

const LABEL: Readonly<Record<CheckField, string>> = {
  test: "Test",
  lint: "Lint",
  typecheck: "Typecheck",
};

/** The three check commands (PS-4), each with where core found its proposal. */
export function ChecksFields({
  view,
  draft,
  onChange,
}: {
  view: Pick<ProjectSetupView, "detected">;
  draft: ChecksDraft;
  onChange: (draft: ChecksDraft) => void;
}) {
  const id = useId();
  return (
    <FieldGroup className="gap-5">
      {CHECK_FIELDS.map((field) => (
        <Field key={field}>
          <FieldLabel htmlFor={`${id}-${field}`}>{LABEL[field]}</FieldLabel>
          <Input
            id={`${id}-${field}`}
            value={draft[field]}
            onChange={(event) => onChange({ ...draft, [field]: event.target.value })}
            placeholder="No command"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-base md:text-sm"
          />
          <FieldDescription>
            <DetectedHint
              detected={detectedValue(view, field)}
              value={draft[field]}
              onUse={(value) => onChange({ ...draft, [field]: value })}
            />
          </FieldDescription>
        </Field>
      ))}
    </FieldGroup>
  );
}
